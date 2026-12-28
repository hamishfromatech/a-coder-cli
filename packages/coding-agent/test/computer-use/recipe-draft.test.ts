import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { buildRecipeDraft } from "../../src/core/tools/computer-use/recipe-draft.ts";

/**
 * The generated source uses top-level `await` and references host globals (`desktop`,
 * `args`), so it is only syntax-checked by wrapping it in an async function body and
 * compiling with vm.Script (compile, never run). A throw means the draft is not valid
 * JavaScript — the injection-safety guarantee.
 */
function assertParses(code: string): void {
	expect(() => new Script(`(async () => {\n${code}\n})`)).not.toThrow();
}

describe("buildRecipeDraft", () => {
	it("returns an empty draft when there are no usable steps (nothing to learn)", () => {
		const draft = buildRecipeDraft({ task: "do nothing", steps: [] });
		expect(draft.code).toBe("");
		expect(draft.stepCount).toBe(0);
		expect(draft.placeholders).toEqual([]);
		expect(draft.notes.join(" ")).toContain("No recorded actions");
	});

	it("filters out steps with no action name", () => {
		const draft = buildRecipeDraft({
			task: "t",
			steps: [{ action: "" }, { action: undefined as unknown as string }],
		});
		expect(draft.code).toBe("");
		expect(draft.stepCount).toBe(0);
	});

	it("records a labelled click by label, never by capture-specific element index", () => {
		const draft = buildRecipeDraft({
			task: "click continue",
			target: { app: "Safari" },
			steps: [{ action: "click", label: "Continue", role: "button" }],
		});
		assertParses(draft.code);
		expect(draft.code).toContain('byLabel(snap, "Continue", "button")');
		expect(draft.code).toContain('const TARGET = { app: "Safari" };');
		// No baked-in element index.
		expect(draft.code).not.toMatch(/element:\s*\d/);
		expect(draft.stepCount).toBe(1);
	});

	it("re-finds controls in a fresh capture and establishes the target first", () => {
		const draft = buildRecipeDraft({ task: "t", steps: [{ action: "click", label: "OK" }] });
		assertParses(draft.code);
		expect(draft.code).toContain("await desktop.capture(TARGET);");
		expect(draft.code).toContain("const snap = await desktop.capture(TARGET);");
		expect(draft.code).toContain("function byLabel(snap, label, role)");
	});

	it("placeholderes typed text and never emits the value as a literal", () => {
		const draft = buildRecipeDraft({
			task: "search for invoices",
			steps: [{ action: "type", label: "Search", text: "top secret invoice 42" }],
		});
		assertParses(draft.code);
		expect(draft.code).toContain("text: args.search");
		expect(draft.code).not.toContain("top secret invoice 42");
		expect(draft.placeholders).toContain("search");
		expect(draft.notes.join(" ")).toContain("typed value replaced with placeholder");
	});

	it("placeholderes a credential value so a password never lands in the draft", () => {
		const draft = buildRecipeDraft({
			task: "sign in",
			steps: [{ action: "type", label: "Password", text: "hunter2", role: "text field" }],
		});
		assertParses(draft.code);
		expect(draft.code).not.toContain("hunter2");
		expect(draft.code).toMatch(/text: args\.\w+/);
	});

	it("placeholderes pixel coordinates instead of emitting fragile literals", () => {
		const draft = buildRecipeDraft({ task: "t", steps: [{ action: "click", coordinate: [120, 340] }] });
		assertParses(draft.code);
		expect(draft.code).toContain("coordinate: args.coordinate");
		expect(draft.code).not.toContain("120");
		expect(draft.code).not.toContain("340");
		expect(draft.placeholders).toContain("coordinate");
	});

	it("placeholderes drag endpoints", () => {
		const draft = buildRecipeDraft({
			task: "drag slider",
			steps: [{ action: "drag", fromCoordinate: [10, 20], toCoordinate: [300, 20] }],
		});
		assertParses(draft.code);
		expect(draft.code).toContain("from_coordinate: args.dragStart");
		expect(draft.code).toContain("to_coordinate: args.dragEnd");
		expect(draft.code).not.toContain("300");
	});

	it("placeholderes set_value like typed text", () => {
		const draft = buildRecipeDraft({
			task: "t",
			steps: [{ action: "set_value", label: "Country", value: "Zimbabwe" }],
		});
		assertParses(draft.code);
		expect(draft.code).not.toContain("Zimbabwe");
		expect(draft.code).toMatch(/value: args\.\w+/);
	});

	it("records non-sensitive keys, scroll, wait and app actions as literals", () => {
		const draft = buildRecipeDraft({
			task: "t",
			steps: [
				{ action: "key", key: "cmd+s" },
				{ action: "scroll", direction: "down", amount: 3 },
				{ action: "wait", seconds: 2 },
				{ action: "launch_app", app: "Notes" },
				{ action: "focus_app", bundleId: "com.apple.Notes" },
			],
		});
		assertParses(draft.code);
		expect(draft.code).toContain('desktop.act("key", { key: "cmd+s" })');
		expect(draft.code).toContain('direction: "down"');
		expect(draft.code).toContain("amount: 3");
		expect(draft.code).toContain("{ seconds: 2 }");
		expect(draft.code).toContain('app: "Notes"');
		expect(draft.code).toContain('bundle_id: "com.apple.Notes"');
	});

	it("de-duplicates placeholder names when the same field is typed into twice", () => {
		const draft = buildRecipeDraft({
			task: "t",
			steps: [
				{ action: "type", label: "Search", text: "first" },
				{ action: "type", label: "Search", text: "second" },
			],
		});
		assertParses(draft.code);
		expect(draft.placeholders).toContain("search");
		expect(draft.placeholders).toContain("search2");
	});

	it("derives a kebab-case suggested name from the task", () => {
		const draft = buildRecipeDraft({ task: "Create a Note in Notes!!!", steps: [{ action: "key", key: "return" }] });
		expect(draft.suggestedName).toBe("create-a-note-in-notes");
	});

	it("falls back to a generic name when the task slugifies to nothing", () => {
		const draft = buildRecipeDraft({ task: "!!! ???", steps: [{ action: "key", key: "return" }] });
		expect(draft.suggestedName).toBe("learned-recipe");
	});

	it("notes and skips an unsupported action without breaking the draft", () => {
		const draft = buildRecipeDraft({
			task: "t",
			steps: [{ action: "teleport" }, { action: "key", key: "return" }],
		});
		assertParses(draft.code);
		expect(draft.notes.join(" ")).toContain("unsupported action");
		expect(draft.code).toContain('desktop.act("key", { key: "return" })');
	});

	it("emits numbered step comments in order", () => {
		const draft = buildRecipeDraft({
			task: "t",
			steps: [
				{ action: "click", label: "First" },
				{ action: "click", label: "Second" },
			],
		});
		assertParses(draft.code);
		expect(draft.code).toContain('// 1. click "First"');
		expect(draft.code).toContain('// 2. click "Second"');
	});

	it("includes the target pid and window_id when known", () => {
		const draft = buildRecipeDraft({
			task: "t",
			target: { app: "Mail", pid: 42, windowId: 7 },
			steps: [{ action: "key", key: "return" }],
		});
		assertParses(draft.code);
		expect(draft.code).toContain("pid: 42");
		expect(draft.code).toContain("window_id: 7");
	});

	describe("injection safety (invalid edits)", () => {
		const hostile = [
			'"; require("child_process"); //',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: adversarial template-injection test input
			"a`b${process.exit()}c",
			"*/ <script>alert(1)</script> //",
			"line1\nline2\rline3",
		];

		it("keeps the generated source valid JavaScript for hostile labels", () => {
			for (const label of hostile) {
				const draft = buildRecipeDraft({
					task: "t",
					target: { app: label },
					steps: [{ action: "click", label, role: label }],
				});
				assertParses(draft.code);
			}
		});

		it("keeps the generated source valid JavaScript for a hostile task in the comment", () => {
			const draft = buildRecipeDraft({
				task: "evil\n// injected\n*/ code(); /*",
				steps: [{ action: "click", label: "OK" }],
			});
			assertParses(draft.code);
			// The task comment must be a single line and cannot carry a newline breakout.
			const taskComment = draft.code.split("\n").find((line) => line.startsWith("// Source task:"));
			expect(taskComment).toBeDefined();
			expect(taskComment).not.toContain("\n");
		});

		it("never lets a typed value or coordinate reach the source verbatim", () => {
			const draft = buildRecipeDraft({
				task: "t",
				steps: [
					{ action: "type", label: '"; System(); //', text: '"); rm -rf /; (' },
					{ action: "click", coordinate: [1, 2] },
				],
			});
			assertParses(draft.code);
			expect(draft.code).not.toContain("rm -rf /");
			expect(draft.code).toContain("coordinate: args.coordinate");
		});

		it("escapes backslashes and quotes in labels so they stay inside the literal", () => {
			const draft = buildRecipeDraft({ task: "t", steps: [{ action: "click", label: 'back\\slash "quote"' }] });
			assertParses(draft.code);
			// JSON.stringify escapes both, so the raw quote/backslash sequence is not present unescaped.
			expect(draft.code).toContain('byLabel(snap, "back\\\\slash \\"quote\\""');
		});
	});
});
