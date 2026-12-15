import { describe, expect, it } from "vitest";
import { buildFimRequest, DEFAULT_FIM_MAX_TOKENS, parseFimResponse } from "../src/core/prediction/fim.ts";

describe("buildFimRequest", () => {
	it("sends prompt/suffix on the OpenAI-compatible route", () => {
		const request = buildFimRequest("openai-compatible", "const x = 1;\n", "return");
		expect(request.prompt).toBe("const x = 1;\n");
		expect(request.suffix).toBe("return");
		expect(request.max_tokens).toBe(DEFAULT_FIM_MAX_TOKENS);
	});

	it("sends llama.cpp's infill fields instead of a prompt", () => {
		const request = buildFimRequest("llama-cpp-infill", "def f():\n", "\treturn");
		expect(request.input_prefix).toBe("def f():\n");
		expect(request.input_suffix).toBe("\treturn");
		expect(request.prompt).toBeUndefined();
	});

	it("never sets llama.cpp input_extra unless the caller passes one", () => {
		expect(buildFimRequest("llama-cpp-infill", "a", "b").input_extra).toBeUndefined();
		expect(buildFimRequest("llama-cpp-infill", "a", "b", { inputExtra: "file.ts" }).input_extra).toBe("file.ts");
	});

	it("puts Ollama's cap inside options, not at the top level", () => {
		const request = buildFimRequest("ollama", "a", "b", { maxTokens: 100 });
		expect(request.max_tokens).toBeUndefined();
		expect((request.options as { num_predict?: number }).num_predict).toBe(100);
	});

	it("keeps Ollama raw so the server does not reformat the completion", () => {
		const request = buildFimRequest("ollama", "a", "b");
		expect(request.raw).toBe(true);
	});

	it("adds stop tokens only when there are any", () => {
		expect(buildFimRequest("openai-compatible", "a", "b").stop).toBeUndefined();
		expect(buildFimRequest("mistral", "a", "b", { stop: ["```"] }).stop).toEqual(["```"]);
	});

	it("always asks for a non-streaming body", () => {
		for (const format of ["openai-compatible", "ollama", "llama-cpp-infill", "mistral"] as const) {
			expect(buildFimRequest(format, "a", "b").stream).toBe(false);
		}
	});

	it("throws on an unknown format rather than silently defaulting to one", () => {
		// the wrong endpoint. sendFimRequest converts this into an error response. // A wrong provider mapping should surface as a failure, not as completions from
		expect(() => buildFimRequest("unknown-format" as never, "a", "b")).toThrow(/unknown FIM wire format/);
	});
});

describe("parseFimResponse", () => {
	it("reads OpenAI-style choices[0].text", () => {
		expect(parseFimResponse("openai-compatible", { choices: [{ text: "\treturn x" }] })).toBe("\treturn x");
	});

	it("reads ollama's response field", () => {
		expect(parseFimResponse("ollama", { response: "x = 1" })).toBe("x = 1");
	});

	it("reads llama.cpp's content field", () => {
		expect(parseFimResponse("llama-cpp-infill", { content: "return y" })).toBe("return y");
	});

	it("joins a mistral content array into text", () => {
		expect(
			parseFimResponse("mistral", {
				choices: [{ message: { content: [{ type: "text", text: "a" }, { text: "b" }] } }],
			}),
		).toBe("ab");
	});

	it("survives missing fields instead of throwing on a half-formed body", () => {
		expect(parseFimResponse("openai-compatible", {})).toBeUndefined();
		expect(parseFimResponse("ollama", null)).toBeUndefined();
		expect(parseFimResponse("unknown-format" as never, { response: "x" })).toBeUndefined();
	});
});
