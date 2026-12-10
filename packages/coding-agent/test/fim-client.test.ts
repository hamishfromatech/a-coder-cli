import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sendFimRequest } from "../src/core/prediction/fim-client.ts";

/**
 * A fake inference server. These behaviours are worth pinning because each one is a
 * real way autocomplete misbehaves: the wrong URL, an auth header the server rejects,
 * a body that never arrives, or a hang on a half-awake local process.
 */
interface fakeServer {
	url: string;
	/** Requests the server saw, in order. */
	received: Array<{ path: string; method?: string; headers: http.IncomingMessage["headers"]; body: string }>;
}

let server: http.Server;
let state: fakeServer;

beforeAll(async () => {
	state = { url: "", received: [] };
	server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk as Buffer));
		request.on("end", () => {
			const body = Buffer.concat(chunks).toString("utf8");
			state.received.push({ path: request.url ?? "/", method: request.method, headers: request.headers, body });

			const path = request.url ?? "";
			// `includes`, not `endsWith`: the endpoint prefix is inserted after these
			// markers, so a full URL looks like "/never-responds/v1/completions".
			if (path.includes("/never-responds")) {
				return; // no response; the client must time out
			}
			if (path.includes("/boom")) {
				response.writeHead(500, { "Content-Type": "text/plain" });
				response.end("internal server error");
				return;
			}

			void body; // recorded above; asserted per-test
			// Echo back in the shape each protocol expects, so parsing stays real.
			const routed = path.endsWith("/api/generate")
				? { response: "\treturn 1" } // ollama
				: path.endsWith("/infill")
					? { content: "\treturn 2" } // llama.cpp
					: path.endsWith("/v1/fim/completions")
						? { choices: [{ message: { content: "\treturn 3" } }] } // mistral
						: { choices: [{ text: "\treturn 4" }] }; // openai-compatible

			response.writeHead(200, { "Content-Type": "application/json" });
			response.end(JSON.stringify(routed));
		});
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (typeof address === "object" && address) state.url = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
	server.close();
	await new Promise<void>((resolve) => {
		server.close(() => resolve());
	});
});

describe("sendFimRequest", () => {
	it("posts prefix and suffix to the format's endpoint", async () => {
		const result = await sendFimRequest({
			prefix: "function add(a, b) {\n  return a",
			suffix: "\n}",
			format: "openai-compatible",
			baseUrl: state.url,
			model: "codestral-latest",
		});

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.text).toBe("return 4");
		const request = state.received.at(-1)!;
		expect(request.method).toBe("POST");
		expect(request.path).toBe("/v1/completions");
		const body = JSON.parse(request.body) as Record<string, unknown>;
		expect(body.prompt).toContain("function add");
		expect(body.suffix).toBe("\n}");
	});

	it("refuses to send for a provider that has no FIM support", async () => {
		const before = state.received.length;
		const result = await sendFimRequest({
			prefix: "const x = 1;\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: state.url,
			provider: "anthropic",
		});

		expect(result.ok).toBe(false);
		expect(String(result.ok === false ? result.error : "")).toContain("do not support FIM");
		expect(state.received.length).toBe(before); // nothing hit the server
	});

	it("never throws on a hung server, and reports the timeout", async () => {
		const result = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: `${state.url}/never-responds`,
			timeout: 150,
		});

		expect(result.ok).toBe(false);
		expect(String(result.ok === false ? result.error : "")).toContain("timed out");
	}, 3_000);

	it("reports the status line of a failing server", async () => {
		const result = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: `${state.url}/boom`,
			timeout: 500,
		});

		expect(result.ok).toBe(false);
		expect(String(result.ok === false ? result.error : "")).toContain("500");
	}, 3_000);

	it("adds a bearer header only when an API key is present", async () => {
		// Node lowercases incoming header names, so `request.headers.Authorization`
		// reads as absent whether or not one was sent. Look it up by lowercase name.
		const authHeader = (index: number): string | undefined => {
			const headers = state.received[index]!.headers;
			for (const key of Object.keys(headers)) {
				if (key.toLowerCase() === "authorization") return String((headers as Record<string, unknown>)[key]);
			}
			return undefined;
		};

		await sendFimRequest({ prefix: "a\n", suffix: "", format: "openai-compatible", baseUrl: state.url });
		expect(authHeader(state.received.length - 1)).toBeUndefined();

		await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: state.url,
			auth: { apiKey: "secret" },
		});
		expect(authHeader(state.received.length - 1)).toBe("Bearer secret");
	}, 3_000);

	it("reads each protocol's own completion field", async () => {
		const cases: Array<{ format: string; path: string; expected: string }> = [
			{ format: "ollama", path: "/api/generate", expected: "return 1" },
			{ format: "llama-cpp-infill", path: "/infill", expected: "return 2" },
			{ format: "mistral", path: "/v1/fim/completions", expected: "return 3" },
		];

		for (const testCase of cases) {
			const result = await sendFimRequest({
				prefix: "a\n",
				suffix: "",
				format: testCase.format as never,
				baseUrl: state.url,
			});
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			// The server prefixes a tab to prove whitespace stripping reaches the caller.
			expect(result.text).toBe(testCase.expected);

			const request = state.received.at(-1)!;
			expect(request.path).toBe(testCase.path);
		}
	});

	it("converts an unknown wire format into a failed request, not a thrown error", async () => {
		// The format can arrive from configuration, so this must resolve.
		await expect(
			sendFimRequest({ prefix: "a\n", suffix: "", format: "nonsense" as never, baseUrl: state.url }),
		).resolves.toEqual(expect.objectContaining({ ok: false }));
	});

	it("appends to a /v1 base without doubling it", async () => {
		// Every OpenAI-compatible provider registry entry in this repo stores its base as
		// https://host/v1, while hand-configured values often omit the suffix. Joining
		// blindly produced /v1/v1/completions and the server answered with a 400.
		const v1 = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: `${state.url}/v1`,
		});
		expect(v1.ok).toBe(true);
		expect(state.received.at(-1)!.path).toBe("/v1/completions");

		const bare = await sendFimRequest({ prefix: "a\n", suffix: "", format: "openai-compatible", baseUrl: state.url });
		expect(bare.ok).toBe(true);
		expect(state.received.at(-1)!.path).toBe("/v1/completions");
	});

	it("drops back to the origin for native APIs rather than nesting them under /v1", async () => {
		// llama.cpp serves /infill at the root alongside its OpenAI tree; Ollama's /api/* is
		// likewise separate. Both must ignore any /v1 already in the base.
		const infill = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "llama-cpp-infill",
			baseUrl: `${state.url}/v1`,
		});
		expect(infill.ok).toBe(true);
		expect(state.received.at(-1)!.path).toBe("/infill");

		const generate = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "ollama",
			baseUrl: `${state.url}/v1`,
		});
		expect(generate.ok).toBe(true);
		expect(state.received.at(-1)!.path).toBe("/api/generate");
	});

	it("does not prefix a base that already carries a path with /v1", async () => {
		// DeepSeek's beta host is https://api.deepseek.com/beta and completions sit directly under
		// it. Treating the base as a host produced /beta/v1/completions, which 404s always.
		const result = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: `${state.url}/beta`,
		});
		expect(result.ok).toBe(true);
		expect(state.received.at(-1)!.path).toBe("/beta/completions");
	});

	it("treats a zero timeout as no timeout rather than an instant abort", async () => {
		// `timeout: 0` means "disabled" elsewhere in this codebase. Passed through unchanged it
		// scheduled an abort on the next tick and failed every request immediately.
		const result = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: state.url,
			timeout: 0,
		});
		if (!result.ok) throw new Error(`expected a completion, got ${result.error}`);
		expect(result.text).toBeTruthy();
	});

	it("honours an externally aborted signal instead of waiting out the timeout", async () => {
		const controller = new AbortController();
		const pending = sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: `${state.url}/never-responds`,
			timeout: 10_000,
			signal: controller.signal,
		});
		setTimeout(() => controller.abort(), 100);
		const result = await pending;
		expect(result.ok).toBe(false); // aborted before the 10s timeout could matter
		// A deliberate abort must be distinguishable from a dead server, and it is not possible
		// by reading the error text: both say "This operation was aborted".
		if (!result.ok) expect(result.reason).toBe("aborted");
	}, 3_000);

	it("reports a timeout as a timeout, not as an abort", async () => {
		const result = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: `${state.url}/never-responds`,
			timeout: 150,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe("timeout");
	}, 3_000);

	it("reports an unreachable server as a network error", async () => {
		const result = await sendFimRequest({
			prefix: "a\n",
			suffix: "",
			format: "openai-compatible",
			baseUrl: "http://127.0.0.1:1",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe("network");
	});
});
