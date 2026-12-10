import { describe, expect, it } from "vitest";
import { buildCommitPrompt, cleanCommitMessage } from "../src/core/git/commit-message.ts";

describe("cleanCommitMessage", () => {
	it("keeps a plain one-liner", () => {
		expect(cleanCommitMessage("Add staged-diff commit messages")).toBe("Add staged-diff commit messages");
	});

	it("strips a fenced code block", () => {
		expect(cleanCommitMessage("```\nFix a null guard in the diff renderer\n```")).toBe(
			"Fix a null guard in the diff renderer",
		);
		expect(cleanCommitMessage("```text\nRemove dead import\n```")).toBe("Remove dead import");
	});

	it("strips a label the model added", () => {
		expect(cleanCommitMessage("Commit message: Add a mode picker")).toBe("Add a mode picker");
	});

	it("strips surrounding quotes and backticks", () => {
		expect(cleanCommitMessage('"Add a lesson reader"')).toBe("Add a lesson reader");
		expect(cleanCommitMessage("`Add a lesson reader`")).toBe("Add a lesson reader");
	});

	it("does not unbalance quotes it did not open and close", () => {
		// A blanket strip turned this into a fragment with an opening quote and no closing one.
		expect(cleanCommitMessage('Rename the option to "strict"')).toBe('Rename the option to "strict"');
	});

	it("leaves a subject that begins with the word Message alone", () => {
		// The label strip is anchored to the whole answer; it must not eat real prose.
		expect(cleanCommitMessage("Messages are stored locally")).toBe("Messages are stored locally");
	});

	it("preserves a body after the subject", () => {
		expect(cleanCommitMessage("Add a lesson reader\n\nLessons render as Markdown.")).toBe(
			"Add a lesson reader\n\nLessons render as Markdown.",
		);
	});

	it("returns an empty string for empty input so callers can reject it", () => {
		expect(cleanCommitMessage("   \n  ")).toBe("");
		expect(cleanCommitMessage("```\n\n```")).toBe("");
	});
});

describe("buildCommitPrompt", () => {
	it("includes both the stat and the diff inside tags", () => {
		const prompt = buildCommitPrompt(" a.ts | 2 +-\n", "diff --git a/a.ts b/a.ts\n+const x = 1;\n");
		expect(prompt).toContain("<stat>");
		expect(prompt).toContain("a.ts | 2 +-");
		expect(prompt).toContain("<diff>");
		expect(prompt).toContain("+const x = 1;");
		expect(prompt).not.toContain("\n\n<diff>\n\n");
	});

	it("trims stray whitespace without dropping content", () => {
		expect(buildCommitPrompt("  stat  ", "\n diff \n")).toContain("diff");
	});
});
