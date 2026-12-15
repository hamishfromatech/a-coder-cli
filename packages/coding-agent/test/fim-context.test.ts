import { describe, expect, it } from "vitest";
import { buildFimContext } from "../src/core/prediction/context.ts";

describe("buildFimContext", () => {
	it("splits the file at the cursor into prefix and suffix", () => {
		const text = "function add(a, b) {\n  return a + b;\n}";
		const result = buildFimContext(text, "function add(a, b) {\n".length);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.prefix).toBe("function add(a, b) {\n");
		expect(result.suffix).toBe("  return a + b;\n}");
	});

	it("rejects a cursor inside a string literal", () => {
		const text = 'const s = "hello";';
		const result = buildFimContext(text, 'const s = "hel'.length);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.reason).toBe("inside-string");
	});

	it("rejects a cursor inside a template literal", () => {
		const text = "`hello world`";
		expect(buildFimContext(text, 7).ok).toBe(false);
	});

	it("allows a string that was already closed on the line", () => {
		const text = 'const s = "hi";\n';
		expect(buildFimContext(text, text.length).ok).toBe(true);
	});

	it("does not mistake a URL inside a string for a comment", () => {
		// The `//` here is data, and the quote closes before the caret. A substring search for
		// "//" rejected this, so no completion was ever offered on lines containing URLs.
		const text = 'const url = "https://api.example.com/v1";';
		expect(buildFimContext(text, text.length).ok).toBe(true);

		// A template literal holds the same trap.
		const template = "const path = `https://cdn.example.io/v1`;"; // backticks inside a string
		expect(buildFimContext(template, template.length).ok).toBe(true);
	});

	it("rejects a cursor in a line comment", () => {
		const text = "// TODO: fix this";
		expect(buildFimContext(text, 8).ok).toBe(false);
	});

	it("allows code after a closed block comment on an earlier line", () => {
		const text = "/** doc */\nconst x = 1;\n";
		expect(buildFimContext(text, text.length - 1).ok).toBe(true);
	});

	it("catches a block comment opened many lines above", () => {
		// A per-line scan cannot see this: the opening `/*` is four lines up.
		const text = "/* docs start here\n * line two\n * still docs\n */\nconst x = 1;";
		expect(buildFimContext(text, text.length - 2).ok).toBe(true);

		const open = "/* docs start here\n * line two\n const y = 3;";
		const rejected = buildFimContext(open, open.length);
		expect(rejected.ok).toBe(false);
		if (rejected.ok) return;
		expect(rejected.reason).toBe("inside-comment");
	});

	it("catches a template literal opened on an earlier line", () => {
		const text = "const s = `line one\nline two";
		const rejected = buildFimContext(text, text.length);
		expect(rejected.ok).toBe(false);
		if (rejected.ok) return;
		expect(rejected.reason).toBe("inside-string");
	});

	it("rejects an empty prefix, so the model is never asked to invent a file start", () => {
		expect(buildFimContext("", 0).ok).toBe(false);
		expect(buildFimContext("   ", 2).ok).toBe(false);
	});

	it("caps the suffix so a large file does not blow the context window", () => {
		const text = `x = 1;\n${"y".repeat(500)}`;
		const result = buildFimContext(text, "x = 1;\n".length, { suffixLimit: 10 });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.suffix.length).toBeLessThanOrEqual(10);
	});

	it("splits a multi-line file at the cursor, wherever it lands", () => {
		const text = "a\nb\nc"; // indices: 0='a' 1='\n' 2='b' 3='\n' 4='c'

		const midLine = buildFimContext(text, 3); // between 'b' and its newline
		expect(midLine.ok).toBe(true);
		if (!midLine.ok) return;
		expect(midLine.prefix).toBe("a\nb");
		expect(midLine.suffix).toBe("\nc");

		const beforeFirstChar = buildFimContext(text, 2); // at the start of line 'b'
		expect(beforeFirstChar.ok).toBe(true);
		if (!beforeFirstChar.ok) return;
		expect(beforeFirstChar.prefix).toBe("a\n");
		expect(beforeFirstChar.suffix).toBe("b\nc");
	});
});

describe("prefix limiting", () => {
	const line = (index: number) => `const value${index} = ${index};\n`;

	it("keeps the whole prefix when it already fits", () => {
		const text = "a + b\n";
		const result = buildFimContext(text, text.length);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.prefix).toBe("a + b\n");
	});

	it("drops early lines when the prefix is larger than the limit", () => {
		let text = "";
		for (let index = 0; index < 200; index++) text += line(index);
		const cursor = text.length - 2; // just inside the last line
		const result = buildFimContext(text, cursor, { prefixLimit: 500 });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		// The cap is approximate but bounded, and it cuts on a line rather than mid-token.
		expect(result.prefix.length).toBeLessThanOrEqual(700);
		expect(result.prefix.startsWith("const value")).toBe(true);
	});

	it("never splits a code point in half", () => {
		// An emoji occupies two code units; cutting between them would send an invalid one.
		const text = `${"x".repeat(200)}\u{1F600}`;
		const result = buildFimContext(text, text.length, { prefixLimit: 9 });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		for (let index = 0; index < result.prefix.length; index++) {
			const code = result.prefix.charCodeAt(index);
			const isHighSurrogate = code >= 0xd800 && code <= 0xdbff;
			if (isHighSurrogate) expect(result.prefix.charCodeAt(index + 1)).toBeGreaterThanOrEqual(0xdc00);
		}
	});
});
