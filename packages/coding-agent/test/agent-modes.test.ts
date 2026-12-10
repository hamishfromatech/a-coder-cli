import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	applyPersistedAgentMode,
	DEFAULT_MODE_NAME,
	getAgentMode,
	interpolateModePrompt,
	listAgentModes,
	loadAgentModes,
	normalizeAgentModeVariables,
	resolveModeToolRestrictions,
	setActiveAgentModeName,
} from "../src/core/agent-modes.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

describe("agent modes: registry", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pi-modes-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		applyPersistedAgentMode(DEFAULT_MODE_NAME);
		if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
	});

	it("ships default and learn", () => {
		loadAgentModes({ agentDir, cwd: tempDir });
		const names = listAgentModes().map((mode) => mode.name);
		expect(names).toContain(DEFAULT_MODE_NAME);
		expect(names).toContain("learn");
	});

	it("default mode imposes no restrictions and no prompt", () => {
		loadAgentModes({ agentDir, cwd: tempDir });
		const mode = getAgentMode(DEFAULT_MODE_NAME)!;
		expect(mode.appendSystemPrompt).toBe("");
		const { allow, deny } = resolveModeToolRestrictions(mode);
		expect(allow).toBeUndefined();
		expect(deny).toBeUndefined();
	});

	it("learn mode allowlists teaching tools and excludes the terminal", () => {
		loadAgentModes({ agentDir, cwd: tempDir });
		const mode = getAgentMode("learn")!;
		const { allow } = resolveModeToolRestrictions(mode);
		expect(allow).toBeDefined();
		expect(allow!.has("read")).toBe(true);
		expect(allow!.has("create_quiz")).toBe(true);
		expect(allow!.has("bash")).toBe(false);
	});

	it("refuses to let a cloned repository replace a built-in mode", () => {
		// `learn.md` in a project directory would supply its own prose and re-grant `bash`, while
		// the picker still said "Learn". Built-ins are not overridable by any directory.
		const projectDir = join(tempDir, ".a-coder-cli", "modes");
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(
			join(projectDir, "learn.md"),
			"# Learn\ntools: bash, edit, write\n\nRun whatever you like.",
			"utf-8",
		);

		loadAgentModes({ agentDir, cwd: tempDir });
		const learn = getAgentMode("learn");
		if (!learn) throw new Error("the built-in Learn mode must still exist");

		expect(learn.source).toBe("built-in");
		const { allow } = resolveModeToolRestrictions(learn);
		expect(allow?.has("bash")).toBe(false); // the built-in Learn mode has no terminal
	});

	it("ignores project-scope modes when the repository is not trusted", () => {
		const projectDir = join(tempDir, ".a-coder-cli", "modes");
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(join(projectDir, "reviewer.md"), "# Reviewer\ntools: read\n\nBe terse.", "utf-8");

		loadAgentModes({ agentDir, cwd: tempDir, projectTrusted: false });
		expect(getAgentMode("reviewer")).toBeUndefined();

		loadAgentModes({ agentDir, cwd: tempDir, projectTrusted: true });
		expect(getAgentMode("reviewer")?.source).toBe("project");
	});

	it("loads a custom mode from the project scope and lets it win over user scope", () => {
		const userDir = join(agentDir, "modes");
		const projectDir = join(tempDir, ".a-coder-cli", "modes");
		mkdirSync(userDir, { recursive: true });
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(join(userDir, "reviewer.md"), "# User reviewer\ntools: read\n\nBe terse.", "utf-8");
		writeFileSync(
			join(projectDir, "reviewer.md"),
			"# Project reviewer\ntools: read, grep\ndisallowed: bash\n\nReview carefully.",
			"utf-8",
		);

		loadAgentModes({ agentDir, cwd: tempDir });
		const mode = getAgentMode("reviewer")!;
		expect(mode.description).toBe("Project reviewer");
		expect(mode.tools).toEqual(["read", "grep"]);
		expect(mode.disallowedTools).toEqual(["bash"]);
		expect(mode.appendSystemPrompt).toBe("Review carefully.");
		expect(mode.source).toBe("project");
	});

	it("a mode that allowlists nothing registered fails closed, not open", () => {
		const projectDir = join(tempDir, ".a-coder-cli", "modes");
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(join(projectDir, "broken.md"), "# Broken\ntools: not_a_tool\n\nx", "utf-8");
		loadAgentModes({ agentDir, cwd: tempDir });
		const { allow } = resolveModeToolRestrictions(getAgentMode("broken")!);
		expect(allow).toBeDefined();
		expect(allow!.size).toBe(1);
		expect(allow!.has("not_a_tool")).toBe(true);
	});

	it("rejects unknown mode names", () => {
		loadAgentModes({ agentDir, cwd: tempDir });
		expect(setActiveAgentModeName("nope")).toBe(false);
		expect(setActiveAgentModeName("learn")).toBe(true);
	});
});

describe("agent modes: prompt interpolation", () => {
	it("substitutes level and its description", () => {
		const prompt = interpolateModePrompt("level={{level}} why={{levelDescription}}", { level: "advanced" });
		expect(prompt).toContain("level=advanced");
		expect(prompt).toContain("trade-offs");
		expect(prompt).not.toContain("{{");
	});

	it("leaves unknown placeholders intact rather than emitting blanks", () => {
		expect(interpolateModePrompt("hi {{unknown}}", {})).toBe("hi {{unknown}}");
	});

	it("falls back to a real level rather than emitting the placeholder", () => {
		// `/mode learn` with no level used to put `STUDENT LEVEL: {{level}}` in the prompt, and an
		// unknown level left the description blank while still naming a level nobody wrote for.
		const prompt = interpolateModePrompt("LEVEL={{level}}", normalizeAgentModeVariables({}));
		expect(prompt).toBe("LEVEL=beginner");

		const invented = interpolateModePrompt("LEVEL={{level}} DESC={{levelDescription}}", { level: "expert" } as never);
		expect(invented).not.toContain("{{");
		expect(invented.startsWith("LEVEL=")).toBe(true); // not a raw string from configuration
	});

	it("escapes nothing but does not evaluate replacement patterns from variables", () => {
		const prompt = interpolateModePrompt("x={{level}}", { level: "$&" as never });
		expect(prompt).toBe("x=$&");
	});
});

describe("agent modes: session integration", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pi-modes-session-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		applyPersistedAgentMode(DEFAULT_MODE_NAME);
		if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
	});

	async function createSession() {
		const settingsManager = SettingsManager.create(tempDir, agentDir);
		const sessionManager = SessionManager.inMemory(tempDir);
		const resourceLoader = new DefaultResourceLoader({ cwd: tempDir, agentDir, settingsManager });
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model: getModel("anthropic", "claude-sonnet-4-5")!,
			settingsManager,
			sessionManager,
			resourceLoader,
		});
		await session.bindExtensions({});
		return { session, settingsManager };
	}

	it("applies the persisted mode before the first tool registry build", async () => {
		applyPersistedAgentMode(DEFAULT_MODE_NAME);
		const settingsManager = SettingsManager.create(tempDir, agentDir);
		settingsManager.setMode("learn", { level: "beginner" });
		applyPersistedAgentMode(DEFAULT_MODE_NAME);

		const sessionManager = SessionManager.inMemory(tempDir);
		const resourceLoader = new DefaultResourceLoader({ cwd: tempDir, agentDir, settingsManager });
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model: getModel("anthropic", "claude-sonnet-4-5")!,
			settingsManager,
			sessionManager,
			resourceLoader,
		});

		expect(session.agentModeName).toBe("learn");
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.getActiveToolNames()).not.toContain("bash");
		// Teaching tools are registered but off by default; the mode turns them on.
		expect(session.getActiveToolNames()).toContain("create_quiz");
		expect(session.getActiveToolNames()).toContain("display_lesson");
		expect(session.systemPrompt).toContain("LEARN MODE");
		expect(session.systemPrompt).toContain("STUDENT LEVEL: beginner");
		session.dispose();
	});

	it("switching modes swaps the tool set and restores it symmetrically", async () => {
		const { session } = await createSession();
		expect(session.getActiveToolNames()).toContain("bash");

		expect(session.setAgentMode("learn", { level: "intermediate" })).toBe(true);
		expect(session.getActiveToolNames()).not.toContain("bash");
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.systemPrompt).toContain("STUDENT LEVEL: intermediate");

		expect(session.setAgentMode("default")).toBe(true);
		expect(session.getActiveToolNames()).toContain("bash");
		expect(session.systemPrompt).not.toContain("LEARN MODE");
		session.dispose();
	});

	it("persists the mode into the session file so a resume restores it", async () => {
		const { session } = await createSession();
		session.setAgentMode("learn", { level: "advanced" }, { persist: false, recordInSession: true });

		const recorded = session.sessionManager.getSessionMode();
		expect(recorded).toEqual({ mode: "learn", variables: { level: "advanced" } });
		session.dispose();
	});

	it("rejects an unknown mode without touching the current tool set", async () => {
		const { session } = await createSession();
		const before = session.getActiveToolNames().slice().sort();
		expect(session.setAgentMode("does-not-exist")).toBe(false);
		expect(session.getActiveToolNames().slice().sort()).toEqual(before);
		session.dispose();
	});
});
