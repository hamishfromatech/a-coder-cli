import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DecisionResult, DecisionsModel } from "@earendil-works/pi-ai";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createDecisionsModels } from "@earendil-works/pi-ai/compat";
import { localDaemon } from "@earendil-works/pi-env";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSession } from "../src/core/agent-session.ts";
import { DecisionGate } from "../src/core/decision-gate.ts";
import { scanProjectDaemon } from "../src/core/project/daemon.ts";
import { decideProjectFit, localProjectFit } from "../src/core/project/fit.ts";
import { markPlanItem, parsePlanItems, resolvePlanItemIndex, rewritePlanItems } from "../src/core/project/plan.ts";
import { ProjectService } from "../src/core/project/service.ts";
import { ProjectStore } from "../src/core/project/store.ts";
import { briefProjectSummary } from "../src/core/project/summary.ts";
import type { ProjectFitAssessment } from "../src/core/project/types.ts";
import type { SettingsManager } from "../src/core/settings-manager.ts";
import { createPlanModeToolDefinition, type PlanModeToolCallbacks } from "../src/core/tools/plan-mode.ts";
import { ProjectTui } from "../src/modes/interactive/project-commands.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const directories = new Set<string>();

afterEach(() => {
	for (const directory of directories) {
		if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
	}
	directories.clear();
});

function tempDir(prefix: string): string {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	directories.add(directory);
	return directory;
}

function fauxModels() {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	return { faux, models };
}

function decisionGate(answers: DecisionResult["answers"]): { gate: DecisionGate; calls: { count: number } } {
	const calls = { count: 0 };
	const model: DecisionsModel<any> = {
		id: "fake-model",
		name: "fake-model",
		api: "systemone",
		provider: "fake",
		baseUrl: "https://fake.invalid/v1",
		contextWindow: 32_000,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	const models = createDecisionsModels();
	models.setProvider({
		id: "fake",
		name: "fake",
		auth: { apiKey: undefined },
		getModels: () => [model],
		postDecisions: async () => {
			calls.count++;
			return {
				api: "systemone",
				provider: "fake",
				model: model.id,
				servedModel: model.id,
				answers,
				stopReason: "stop",
				durationMs: 5,
				timestamp: Date.now(),
			};
		},
	});
	const gate = new DecisionGate({ models, getSettings: () => ({ provider: "fake", model: "fake-model" }) });
	return { gate, calls };
}

const LONG_PLAN = [
	"# Migration plan",
	"",
	"- [ ] Inventory the modules that import the legacy client",
	"- [ ] Extract the shared transport interface",
	"- [ ] Migrate the billing module and its tests",
	"- [ ] Migrate the search module and its tests",
	"- [ ] Migrate the notifications module and its tests",
	"- [ ] Replace the feature flags",
	"- [ ] Update the deployment docs",
	"- [ ] Run the full test suite and fix regressions",
	"- [ ] Deploy to staging and verify",
	"- [ ] Roll out to production",
].join("\n");

const TINY_PLAN = "# Fix\n- [ ] Fix the typo in README";

const QUICK_FIT: ProjectFitAssessment = {
	recommendation: "quick_session",
	confidence: 0.6,
	horizon: 0.15,
	parallelWork: 0.2,
	needsRemoteEnv: 0.2,
	checkpointFrequency: 0.2,
	budgetTier: "small",
	reasons: ["test fixture"],
	engine: "local",
};

describe("project plan + fit", () => {
	it("briefs long summaries to a compact status preview", () => {
		const brief = briefProjectSummary("First line.\n\nSecond line.\nThird line.", 2, 100);
		expect(brief).toBe("First line. Second line.\u2026");
		expect(briefProjectSummary("A very long sentence that gets clipped", 2, 10)).toBe("A very lon\u2026");
		expect(briefProjectSummary("Short summary")).toBe("Short summary");
		expect(briefProjectSummary(undefined)).toBeUndefined();
	});

	it("parses checklist and numbered plan items", () => {
		const items = parsePlanItems(`${LONG_PLAN}\n1. Final review\n- [x] Already done`);
		// With a checklist present, the plain numbered bullet is prose, not a task.
		expect(items).toHaveLength(11);
		expect(items[0]).toMatchObject({
			index: 0,
			text: "Inventory the modules that import the legacy client",
			done: false,
		});
		expect(items[10]).toMatchObject({ text: "Already done", done: true });
		const numbered = parsePlanItems("1. Final review\n2. Ship it");
		expect(numbered.map((item) => item.text)).toEqual(["Final review", "Ship it"]);
	});

	it("falls back to a local heuristic without a decision model", () => {
		expect(localProjectFit({ goal: "migrate everything", plan: LONG_PLAN }).recommendation).toBe(
			"long_running_project",
		);
		expect(localProjectFit({ goal: "fix typo", plan: TINY_PLAN }).recommendation).toBe("quick_session");
		expect(localProjectFit({ goal: "something", plan: "" }).recommendation).toBe("unclear");
	});

	it("asks the decision model for the project-fit verdict and records a trace", async () => {
		const { gate, calls } = decisionGate({
			needs_durable: {
				type: "choice",
				choice: "long_running_project",
				probabilities: { long_running_project: 0.8, quick_session: 0.15, unclear: 0.05 },
				confidence: 0.8,
			},
			horizon: { type: "score", score: 4 },
			parallel_work: { type: "noul", noul: 0.8 },
			needs_remote_env: { type: "noul", noul: 0.1 },
			checkpoint_frequency: { type: "score", score: 2 },
			budget_tier: { type: "choice", choice: "large", probabilities: { large: 0.7, medium: 0.3 } },
		});
		const fit = await decideProjectFit(gate, { goal: "migrate the legacy client", plan: LONG_PLAN });
		expect(calls.count).toBe(1);
		expect(fit).toMatchObject({
			recommendation: "long_running_project",
			confidence: 0.8,
			parallelWork: 0.8,
			budgetTier: "large",
			engine: "decision",
			model: "fake-model",
		});
		expect(fit.horizon).toBeCloseTo(4 / 5, 5);
		expect(fit.checkpointFrequency).toBeCloseTo(0.5, 5);
		const trace = gate.getTrace();
		expect(trace.some((entry) => entry.use === "project-fit" && entry.action === "long_running_project")).toBe(true);
	});

	it("uses the local heuristic when the configured decision model is unreachable", async () => {
		const models = createDecisionsModels();
		const gate = new DecisionGate({ models, getSettings: () => ({ provider: "missing", model: "missing" }) });
		const fit = await decideProjectFit(gate, { goal: "migrate the legacy client", plan: LONG_PLAN });
		expect(fit.engine).toBe("local");
		expect(fit.recommendation).toBe("long_running_project");
		expect(gate.getTrace().some((entry) => entry.use === "project-fit" && entry.engine === "local")).toBe(true);
	});
});

describe("project store + durable run", () => {
	it("persists project records and plan files", () => {
		const root = tempDir("project-store-");
		const store = new ProjectStore(root);
		const record = {
			id: "demo-1",
			title: "Demo",
			goal: "do the demo",
			cwd: root,
			provider: "faux",
			modelId: "faux-1",
			createdAt: 1,
			updatedAt: 1,
			status: "idle" as const,
			budget: { maxRounds: 2 },
			usage: { rounds: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
			pending: [],
		};
		store.create(record, "# Plan\n- [ ] one");
		expect(store.get("demo-1")?.goal).toBe("do the demo");
		expect(readFileSync(store.planPath("demo-1"), "utf8")).toContain("- [ ] one");
		expect(store.list().map((item) => item.id)).toEqual(["demo-1"]);
		expect(store.remove("demo-1")).toBe(true);
		expect(store.get("demo-1")).toBeUndefined();
	});

	it("runs a project turn on the durable harness with coding tools", async () => {
		const projectsDir = tempDir("project-run-projects-");
		const cwd = tempDir("project-run-cwd-");
		const { faux, models } = fauxModels();
		// No policy restrictions: writes run without a gate or approval.
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
		});
		const record = await service.create({
			title: "Write greeting",
			goal: "create hello.txt with a greeting",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "hello.txt", content: "hello from durable" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Created hello.txt."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");
		expect(result.summary).toContain("Created hello.txt");
		expect(result.rounds).toBe(1);
		expect(readFileSync(join(cwd, "hello.txt"), "utf8")).toBe("hello from durable");
		expect(service.get(record.id)?.status).toBe("done");
		expect(service.get(record.id)?.usage.rounds).toBe(1);
		expect(existsSync(service.store.durableDir(record.id))).toBe(true);
	});

	it("marks the project done when the agent calls project_finish", async () => {
		const projectsDir = tempDir("project-finish-projects-");
		const cwd = tempDir("project-finish-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "finish the thing",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("project_finish", { summary: "All plan items are complete." })], {
				stopReason: "toolUse",
			}),
		]);
		const result = await service.run(record.id, { maxRounds: 3 });
		expect(result.status).toBe("done");
		expect(result.finished).toBe(true);
		expect(result.summary).toContain("All plan items are complete");
		expect(result.rounds).toBe(1);
	});
});

describe("project permission gate", () => {
	it("allows a session-granted write once the decision model says allow_session", async () => {
		const projectsDir = tempDir("project-gate-projects-");
		const cwd = tempDir("project-gate-cwd-");
		mkdirSync(join(cwd, "src"), { recursive: true });
		const { faux, models } = fauxModels();
		const { gate, calls } = decisionGate({
			verdict: { type: "choice", choice: "allow_session", probabilities: { allow_session: 0.9 }, confidence: 0.9 },
			risk: { type: "score", score: 0 },
			reversible: { type: "noul", noul: 0.95 },
			scope: { type: "choice", choice: "project", probabilities: { project: 0.9 } },
			matches_plan: { type: "noul", noul: 0.9 },
		});
		const service = new ProjectService({ projectsDir, models, decisions: gate });
		const record = await service.create({
			goal: "write two project files",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "src/a.txt", content: "one" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("write", { path: "src/b.txt", content: "two" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Both files written."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");
		// Only the first write needed the gate: allow_session added write(src/*).
		const permissionTrace = gate.getTrace().filter((entry) => entry.use === "permission");
		expect(permissionTrace).toHaveLength(1);
		expect(permissionTrace[0]?.action).toBe("allow_session");
		expect(calls.count).toBeGreaterThanOrEqual(1);
		expect(readFileSync(join(cwd, "src/a.txt"), "utf8")).toBe("one");
		expect(readFileSync(join(cwd, "src/b.txt"), "utf8")).toBe("two");
	});

	it("parks a prompt verdict as an approval request and runs after the user allows it", async () => {
		const projectsDir = tempDir("project-approval-projects-");
		const cwd = tempDir("project-approval-cwd-");
		const { faux, models } = fauxModels();
		// No decision model: the default soft-deny policy parks mutating calls for approval.
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "create the approved file",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "approved.txt", content: "ok" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Wrote the approved file."),
		]);
		const pendingSeen: string[] = [];
		const runPromise = service.run(record.id, {
			maxRounds: 1,
			onPending: (request) => pendingSeen.push(`${request.kind}:${request.tool ?? ""}`),
		});
		let pending = service.get(record.id)?.pending[0];
		for (let i = 0; i < 400 && !pending; i++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
			pending = service.get(record.id)?.pending[0];
		}
		expect(pending?.kind).toBe("approval");
		expect(pending?.tool).toBe("write");
		expect(existsSync(join(cwd, "approved.txt"))).toBe(false);
		await service.resolvePending(record.id, pending!.key, { allow: true });
		const result = await runPromise;
		expect(result.status).toBe("done");
		expect(readFileSync(join(cwd, "approved.txt"), "utf8")).toBe("ok");
		expect(pendingSeen).toContain("approval:write");
		expect(service.get(record.id)?.pending).toEqual([]);
	});

	it("blocks the tool call when the user denies a parked approval", async () => {
		const projectsDir = tempDir("project-deny-projects-");
		const cwd = tempDir("project-deny-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "create the denied file",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "denied.txt", content: "no" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("The write was denied."),
		]);
		const runPromise = service.run(record.id, { maxRounds: 1 });
		let pending = service.get(record.id)?.pending[0];
		for (let i = 0; i < 400 && !pending; i++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
			pending = service.get(record.id)?.pending[0];
		}
		expect(pending?.kind).toBe("approval");
		await service.resolvePending(record.id, pending!.key, { allow: false });
		const result = await runPromise;
		expect(result.status).toBe("done");
		expect(existsSync(join(cwd, "denied.txt"))).toBe(false);
	});
});

describe("project ask_user + supervisor", () => {
	it("parks on ask_user and resumes with the user's answer", async () => {
		const projectsDir = tempDir("project-ask-projects-");
		const cwd = tempDir("project-ask-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "pick a branch and continue",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("ask_user", { question: "Which branch should I use?" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Using main."),
		]);
		const runPromise = service.run(record.id, { maxRounds: 1 });
		let pending = service.get(record.id)?.pending[0];
		for (let i = 0; i < 400 && !pending; i++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
			pending = service.get(record.id)?.pending[0];
		}
		expect(pending?.kind).toBe("question");
		expect(pending?.question).toBe("Which branch should I use?");
		await service.resolvePending(record.id, pending!.key, { text: "main" });
		const result = await runPromise;
		expect(result.status).toBe("done");
		expect(result.summary).toContain("Using main");
	});

	it("lets the decision-model supervisor ask for input with a blocker", async () => {
		const projectsDir = tempDir("project-supervisor-ask-");
		const cwd = tempDir("project-supervisor-ask-cwd-");
		const { faux, models } = fauxModels();
		const { gate } = decisionGate({
			next: {
				type: "choice",
				choice: "ask_user",
				probabilities: { continue: 0.15, ask_user: 0.8, done: 0.03, blocked: 0.02 },
				confidence: 0.8,
			},
			progress: { type: "noul", noul: 0.6 },
			completion: { type: "score", score: 3 },
			blocker: { type: "choice", choice: "approval", probabilities: { approval: 0.8 }, confidence: 0.8 },
		});
		const service = new ProjectService({ projectsDir, models, decisions: gate });
		const record = await service.create({
			goal: "ship the feature",
			plan: TINY_PLAN,
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([fauxAssistantMessage("Ready to deploy; need approval.")]);
		const result = await service.run(record.id, { maxRounds: 3 });
		expect(result.status).toBe("waiting");
		expect(service.get(record.id)?.waitingQuestion).toContain("approval");
		expect(gate.getTrace().some((entry) => entry.use === "auto-continue" && entry.action === "ask_user")).toBe(true);
	});

	it("continues on a supervisor continue decision and stops at the round budget", async () => {
		const projectsDir = tempDir("project-supervisor-continue-");
		const cwd = tempDir("project-supervisor-continue-cwd-");
		const { faux, models } = fauxModels();
		const { gate } = decisionGate({
			next: {
				type: "choice",
				choice: "continue",
				probabilities: { continue: 0.85, ask_user: 0.05, done: 0.05, blocked: 0.05 },
				confidence: 0.85,
			},
			progress: { type: "noul", noul: 0.8 },
			completion: { type: "score", score: 3 },
		});
		const service = new ProjectService({ projectsDir, models, decisions: gate });
		const record = await service.create({
			goal: "do the two-part work",
			plan: LONG_PLAN,
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([fauxAssistantMessage("Finished part 1."), fauxAssistantMessage("Finished part 2.")]);
		const result = await service.run(record.id, { maxRounds: 2 });
		expect(result.rounds).toBe(2);
		expect(result.status).toBe("paused");
		expect(result.summary).toContain("Finished part 2");
		const continueDecisions = gate
			.getTrace()
			.filter((entry) => entry.use === "auto-continue" && entry.action === "continue");
		// Round 1 decided to continue; round 2 decided to continue again, then the round budget stopped it.
		expect(continueDecisions).toHaveLength(2);
	});
});

describe("plan-mode exit project fit", () => {
	it("includes the project-fit verdict in the plan_mode tool result", async () => {
		let planMode = false;
		let savedPlan: string | undefined;
		const callbacks: PlanModeToolCallbacks = {
			getPlanMode: () => planMode,
			setPlanMode: (enabled) => {
				planMode = enabled;
			},
			getPlanFilePath: () => "/tmp/plan.md",
			persistPlan: (plan) => {
				savedPlan = plan;
			},
			assessProjectFit: async () => ({
				recommendation: "long_running_project",
				confidence: 0.82,
				horizon: 0.8,
				parallelWork: 0.5,
				needsRemoteEnv: 0.2,
				checkpointFrequency: 0.4,
				budgetTier: "medium",
				reasons: ["test"],
				engine: "local",
			}),
		};
		const tool = createPlanModeToolDefinition(callbacks);
		await tool.execute("t1", { enabled: true }, undefined, undefined, {} as never);
		const result = await tool.execute("t2", { enabled: false, plan: LONG_PLAN }, undefined, undefined, {} as never);
		expect(savedPlan).toBe(LONG_PLAN);
		expect(result.details).toMatchObject({
			enabled: false,
			planSaved: true,
			projectFit: { recommendation: "long_running_project", confidence: 0.82, budgetTier: "medium" },
		});
		const text = (result.content[0] as { text: string }).text;
		expect(text).toContain("Project fit: long_running_project (confidence 0.82, budget medium)");
		expect(text).toContain("a-coder-cli project start");
	});
});

describe("project worktree isolation", () => {
	it("runs a worktree project in its own git worktree", async () => {
		const projectsDir = tempDir("project-wt-projects-");
		const cwd = tempDir("project-wt-repo-");
		execFileSync("git", ["init", "-q"], { cwd });
		writeFileSync(join(cwd, "README.md"), "base\n");
		execFileSync("git", ["add", "README.md"], { cwd });
		execFileSync("git", ["-c", "user.email=e2e@example.com", "-c", "user.name=E2E", "commit", "-q", "-m", "init"], {
			cwd,
		});
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
		});
		const record = await service.create({
			goal: "add a file in an isolated worktree",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			env: { kind: "worktree" },
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		expect(record.env?.kind).toBe("worktree");
		expect(record.env?.path).toBeTruthy();
		expect(record.env?.branch).toContain("acoder/project-");
		expect(existsSync(record.env!.path!)).toBe(true);
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "worktree.txt", content: "isolated" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Wrote worktree.txt."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");
		expect(readFileSync(join(record.env!.path!, "worktree.txt"), "utf8")).toBe("isolated");
		expect(existsSync(join(cwd, "worktree.txt"))).toBe(false);
	});
});

describe("project TUI (/project)", () => {
	function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
		const started = Date.now();
		return new Promise((resolve, reject) => {
			const tick = () => {
				if (check()) return resolve();
				if (Date.now() - started > timeoutMs) return reject(new Error("timed out waiting for condition"));
				setTimeout(tick, 10);
			};
			tick();
		});
	}

	it("starts from the session plan, attaches in the background, and approves a parked call", async () => {
		initTheme("dark");
		const projectsDir = tempDir("project-tui-projects-");
		const cwd = tempDir("project-tui-cwd-");
		const planPath = join(tempDir("project-tui-plan-"), "plan.md");
		writeFileSync(planPath, TINY_PLAN);
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models });
		const output: string[] = [];
		const session = {
			cwd,
			model: { provider: "faux", id: "faux-1" },
			thinkingLevel: "high",
			getPlanFilePath: () => planPath,
		} as unknown as AgentSession;
		const tui = new ProjectTui({
			session,
			settingsManager: {} as SettingsManager,
			print: (text) => output.push(text),
			createService: () => service,
		});

		await tui.handle("start create the tui file");
		const started = output.join("\n");
		expect(started).toContain("Started project");
		const record = service.list()[0]!;
		expect(record.plan).toContain("Fix the typo");
		expect(record.modelId).toBe("faux-1");

		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "tui.txt", content: "from tui" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Wrote tui.txt."),
		]);
		await tui.handle(`run ${record.id}`);
		await waitFor(() => output.some((text) => text.includes("/project approve")));
		expect(tui.getRunningIds()).toContain(record.id);
		expect(existsSync(join(cwd, "tui.txt"))).toBe(false);

		await tui.handle(`approve ${record.id} ${service.get(record.id)!.pending[0]!.key}`);
		await waitFor(() => tui.getRunningIds().length === 0);
		const all = output.join("\n");
		expect(all).toContain("Approved");
		expect(all).toContain("done");
		expect(readFileSync(join(cwd, "tui.txt"), "utf8")).toBe("from tui");
		expect(service.get(record.id)?.pending).toEqual([]);
	});
});

describe("project execution env + opt-in tools", () => {
	it("runs tools through the local pi-env daemon when env.kind is daemon", async () => {
		const daemonBinary = localDaemon();
		if (!existsSync(daemonBinary)) return; // daemon not built on this machine; packages/env covers the daemon itself
		const projectsDir = tempDir("project-daemon-projects-");
		const cwd = tempDir("project-daemon-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
		});
		const record = await service.create({
			goal: "write a file through the daemon",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			env: { kind: "daemon" },
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		expect(record.env?.kind).toBe("daemon");
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "daemon.txt", content: "via daemon" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Wrote daemon.txt."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");
		expect(readFileSync(join(cwd, "daemon.txt"), "utf8")).toBe("via daemon");
	});

	it("installs the durable codemode extension when tools includes codemode", async () => {
		const projectsDir = tempDir("project-codemode-projects-");
		const cwd = tempDir("project-codemode-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
		});
		const record = await service.create({
			goal: "write a file from a codemode script",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			tools: ["codemode"],
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		expect(record.tools).toEqual(["codemode"]);
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: 'await tools.write({ path: "from-codemode.txt", content: "made by script" }); return 1;',
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Script wrote the file."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");
		expect(readFileSync(join(cwd, "from-codemode.txt"), "utf8")).toBe("made by script");
	});
});

describe("project stopWhenParked, deadlines, and daemon resume", () => {
	it("returns at a parked approval (stopWhenParked) and resolves to done when answered later", async () => {
		const projectsDir = tempDir("project-park-projects-");
		const cwd = tempDir("project-park-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "parked write",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "parked.txt", content: "parks ok" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Wrote parked.txt after approval."),
		]);
		const parked = await service.run(record.id, { maxRounds: 1, stopWhenParked: true });
		expect(parked.status).toBe("waiting");
		expect(parked.pending).toHaveLength(1);
		expect(parked.pending[0]?.kind).toBe("approval");
		expect(parked.pending[0]?.expiresAt).toBeGreaterThan(Date.now());
		expect(existsSync(join(cwd, "parked.txt"))).toBe(false);
		expect(service.get(record.id)?.status).toBe("waiting");

		// Answered later without a live harness: reopens storage, signals, settles and finalizes.
		await service.resolvePending(record.id, parked.pending[0]!.key, { allow: true });
		expect(readFileSync(join(cwd, "parked.txt"), "utf8")).toBe("parks ok");
		expect(service.get(record.id)?.pending).toEqual([]);
		expect(service.get(record.id)?.status).toBe("done");
		expect(service.get(record.id)?.summary).toContain("after approval");
	});

	it("expires a parked approval past its deadline and lets the run continue", async () => {
		let clock = Date.UTC(2026, 11, 24, 0, 0, 0);
		const projectsDir = tempDir("project-expire-projects-");
		const cwd = tempDir("project-expire-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models, now: () => clock });
		const record = await service.create({
			goal: "expired approval",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "expired.txt", content: "no" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("The write was blocked because approval expired; continuing."),
		]);
		const parked = await service.run(record.id, { maxRounds: 1, stopWhenParked: true });
		expect(parked.status).toBe("waiting");
		expect(parked.pending[0]?.expiresAt).toBe(clock + 24 * 60 * 60 * 1000);

		clock += 25 * 60 * 60 * 1000;
		const resumed = await service.run(record.id, {
			maxRounds: 1,
			stopWhenParked: true,
			announcePending: false,
		});
		expect(resumed.pending).toEqual([]);
		expect(existsSync(join(cwd, "expired.txt"))).toBe(false);
		expect(resumed.status).toBe("done");
		expect(resumed.summary).toContain("blocked");
	});

	it("daemon scan resumes a crash-left running project", async () => {
		const projectsDir = tempDir("project-daemon-crash-projects-");
		const cwd = tempDir("project-daemon-crash-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
		});
		const record = await service.create({
			goal: "recover after crash",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		// Simulate a process that died leaving the project `running`.
		record.status = "running";
		service.store.save(record);
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "recovered.txt", content: "resumed" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Recovered and wrote the file."),
		]);
		const lines: string[] = [];
		const scan = await scanProjectDaemon({ service, maxRounds: 1, log: (line) => lines.push(line) });
		expect(scan.resumed).toEqual([record.id]);
		expect(service.get(record.id)?.status).toBe("done");
		expect(readFileSync(join(cwd, "recovered.txt"), "utf8")).toBe("resumed");
		expect(lines.join("\n")).toContain("interrupted run");
	});

	it("daemon autoApprove answers a parked approval and finishes the run", async () => {
		const projectsDir = tempDir("project-daemon-auto-projects-");
		const cwd = tempDir("project-daemon-auto-cwd-");
		const { faux, models } = fauxModels();
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "auto approved write",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "auto.txt", content: "auto ok" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Auto approved and wrote auto.txt."),
		]);
		const parked = await service.run(record.id, { maxRounds: 1, stopWhenParked: true });
		expect(parked.status).toBe("waiting");
		expect(parked.pending).toHaveLength(1);

		const scan = await scanProjectDaemon({ service, maxRounds: 1, autoApprove: true });
		expect(scan.resumed).toEqual([record.id]);
		expect(readFileSync(join(cwd, "auto.txt"), "utf8")).toBe("auto ok");
		expect(service.get(record.id)?.pending).toEqual([]);
		expect(service.get(record.id)?.status).toBe("done");
	});
});

describe("project plan checkbox sync", () => {
	it("rewrites checkboxes by index and text snippet", () => {
		const plan = "# Plan\n\n- [ ] first\n3. [x] third\n\n## Notes\n- keep this bullet as prose";
		expect(rewritePlanItems(plan, new Map([[0, true]]))).toBe(
			"# Plan\n\n- [x] first\n3. [x] third\n\n## Notes\n- keep this bullet as prose",
		);
		expect(markPlanItem(plan, "first")).toMatchObject({ index: 0, text: "first", done: true });
		expect(markPlanItem(plan, "first")?.plan).toContain("- [x] first");
		const reopened = markPlanItem(plan, "third", false);
		expect(reopened).toMatchObject({ index: 1, text: "third", done: false });
		expect(reopened?.plan).toContain("3. [ ] third");
		expect(markPlanItem(plan, "missing")).toBeUndefined();
		expect(resolvePlanItemIndex(plan, "third")).toBe(1);
		// Bullet notes are not plan items when the plan has a checklist.
		expect(parsePlanItems(plan).map((item) => item.text)).toEqual(["first", "third"]);
	});

	it("falls back to every list item when a plan has no checkboxes", () => {
		const plan = "# Steps\n\n- scaffold\n2. build\n- test";
		expect(parsePlanItems(plan).map((item) => item.text)).toEqual(["scaffold", "build", "test"]);
		expect(rewritePlanItems(plan, new Map([[1, true]]))).toBe("# Steps\n\n- scaffold\n2. [x] build\n- test");
	});

	it("checks off plan items via project_update_plan, syncs the plan file, and completes the rest on finish", async () => {
		const projectsDir = tempDir("project-plan-projects-");
		const cwd = tempDir("project-plan-cwd-");
		const planFile = join(cwd, "plan.md");
		writeFileSync(planFile, "# Work\n- [ ] step one\n- [ ] step two\n1. [ ] step three", "utf8");
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
		});
		const { record } = await service.startFromPlan({
			goal: "sync plan checkboxes",
			planFile,
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});

		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("project_update_plan", { item: "step two" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Step two is done."),
		]);
		const first = await service.run(record.id, { maxRounds: 1 });
		expect(first.finished).toBe(false);
		const midway = service.get(record.id)!;
		expect(midway.plan).toBe("# Work\n- [ ] step one\n- [x] step two\n1. [ ] step three");
		expect(readFileSync(planFile, "utf8")).toBe(midway.plan);
		expect(readFileSync(join(projectsDir, record.id, "plan.md"), "utf8")).toBe(midway.plan);
		expect(parsePlanItems(midway.plan).map((item) => item.done)).toEqual([false, true, false]);

		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("project_finish", { summary: "All plan steps completed." })], {
				stopReason: "toolUse",
			}),
		]);
		const second = await service.run(record.id, { maxRounds: 1, prompt: "Finish the remaining plan items." });
		expect(second.status).toBe("done");
		expect(second.finished).toBe(true);
		const final = service.get(record.id)!;
		expect(final.plan).toBe("# Work\n- [x] step one\n- [x] step two\n1. [x] step three");
		expect(readFileSync(planFile, "utf8")).toBe(final.plan);
		expect(readFileSync(join(projectsDir, record.id, "plan.md"), "utf8")).toBe(final.plan);
	});
});

describe("project summaries, transcript, and change events", () => {
	it("summarizes plan progress, reads the durable transcript read-only, and emits change events", async () => {
		const projectsDir = tempDir("project-summary-projects-");
		const cwd = tempDir("project-summary-cwd-");
		const events: string[] = [];
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			policies: { softDeny: [], allow: [], hardDeny: [] },
			onEvent: (event) => events.push(event.type),
		});
		const record = await service.create({
			goal: "summarize me",
			plan: "# Plan\n- [ ] first step\n- [ ] second step",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "done.txt", content: "ok" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Wrote done.txt."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");

		const summary = service.summary(record.id)!;
		expect(summary.plan).toMatchObject({ total: 2, done: 0, next: "first step" });
		expect(summary.plan?.items.map((item) => item.text)).toEqual(["first step", "second step"]);
		expect(summary.usage.rounds).toBe(1);
		expect(summary.pending).toEqual([]);
		expect(service.summaries().map((p) => p.id)).toContain(record.id);

		const entries = await service.getTranscript(record.id);
		expect(entries[0]?.role).toBe("user");
		expect(entries.some((entry) => entry.role === "assistant" && entry.text.includes("Wrote done.txt."))).toBe(true);
		expect(entries.find((entry) => entry.role === "tool")?.toolName).toBe("write");
		expect(await service.getTranscript(record.id, 2)).toHaveLength(2);
		expect(await service.getTranscript("no-such-project")).toEqual([]);

		expect(events).toContain("updated");
		expect(service.remove(record.id)).toBe(true);
		expect(events).toContain("removed");
		expect(service.summaries().some((p) => p.id === record.id)).toBe(false);
	});

	it("always allows the project_update_plan control tool through the permission gate", async () => {
		const projectsDir = tempDir("project-control-gate-projects-");
		const cwd = tempDir("project-control-gate-cwd-");
		const { faux, models } = fauxModels();
		// Default policies (soft-deny mutating tools): a plan update must not park for approval.
		const service = new ProjectService({ projectsDir, models });
		const record = await service.create({
			goal: "check off a plan item",
			plan: "# Plan\n- [ ] first step\n- [ ] second step",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("project_update_plan", { item: "0" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Marked step 1 done."),
		]);
		const result = await service.run(record.id, { maxRounds: 1 });
		expect(result.status).toBe("done");
		expect(result.pending).toEqual([]);
		expect(service.get(record.id)?.plan).toContain("- [x] first step");
	});

	it("emits pending and resolved events around a parked approval", async () => {
		const projectsDir = tempDir("project-event-projects-");
		const cwd = tempDir("project-event-cwd-");
		const events: string[] = [];
		const { faux, models } = fauxModels();
		const service = new ProjectService({
			projectsDir,
			models,
			onEvent: (event) => events.push(event.type),
		});
		const record = await service.create({
			goal: "park for events",
			cwd,
			provider: "faux",
			modelId: "faux-1",
			fit: { ...QUICK_FIT, recommendation: "long_running_project" },
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "evt.txt", content: "ok" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Wrote evt.txt."),
		]);
		const parked = await service.run(record.id, { maxRounds: 1, stopWhenParked: true });
		expect(parked.status).toBe("waiting");
		expect(events).toContain("pending");
		const pending = service.summary(record.id)!.pending[0]!;
		await service.resolvePending(record.id, pending.key, { allow: true });
		expect(events).toContain("resolved");
		expect(service.summary(record.id)!.pending).toEqual([]);
	});
});
