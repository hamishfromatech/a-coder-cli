/**
 * Durable projects — TUI slash-command surface (`/project`).
 *
 * Text-first: create a durable project from the session's plan file, run it in
 * the background while staying attached in this TUI, answer parked tool
 * approvals and ask_user questions by key, and inspect budget/usage/status.
 */

import { existsSync, readFileSync } from "node:fs";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { getAgentDir } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import { parsePlanItems } from "../../core/project/plan.ts";
import { agentProjectsDir, createProjectService } from "../../core/project/runtime.ts";
import type { ProjectService } from "../../core/project/service.ts";
import { briefProjectSummary } from "../../core/project/summary.ts";
import type { ProjectFitAssessment, ProjectPendingRequest, ProjectRecord } from "../../core/project/types.ts";
import type { SettingsManager } from "../../core/settings-manager.ts";
import { theme } from "./theme/theme.ts";

function dim(text: string): string {
	return theme.fg("dim", text);
}

function bold(text: string): string {
	return theme.bold(text);
}

function errorText(text: string): string {
	return theme.fg("error", text);
}

export interface ProjectTuiOptions {
	readonly session: AgentSession;
	readonly settingsManager: SettingsManager;
	readonly print: (text: string) => void;
	/** Projects directory; defaults to `<agentDir>/projects`. */
	readonly projectsDir?: string;
	/** Test/host hook: build the service (defaults to the registry-backed service). */
	readonly createService?: () => ProjectService;
}

function formatFit(fit: ProjectFitAssessment): string {
	return `Project fit: ${fit.recommendation} (confidence ${fit.confidence.toFixed(2)}, engine ${fit.engine}, budget ${fit.budgetTier})`;
}

function formatRecord(record: ProjectRecord): string {
	const lines = [
		`${bold(record.id)} ${record.title} [${record.status}]`,
		dim(`  goal: ${record.goal}`),
		dim(
			`  cwd: ${record.cwd}${record.env && record.env.kind !== "local" ? ` (${record.env.kind}${record.env.kind === "ssh" && record.env.ssh ? ` ${record.env.ssh.host}` : record.env.kind === "worktree" && record.env.path ? ` ${record.env.path}` : ""})` : ""}${record.tools && record.tools.length > 0 ? ` · tools: ${record.tools.join(", ")}` : ""}`,
		),
		dim(
			`  model: ${record.provider}/${record.modelId}${record.thinkingLevel ? ` (${record.thinkingLevel})` : ""} · usage: rounds=${record.usage.rounds} tokens=${record.usage.inputTokens + record.usage.outputTokens}`,
		),
	];
	const planItems = parsePlanItems(record.plan);
	if (planItems.length > 0) {
		const open = planItems.filter((item) => !item.done);
		lines.push(
			dim(
				`  plan: ${planItems.length - open.length}/${planItems.length} items done${open[0] ? ` · next: ${open[0].text}` : ""}`,
			),
		);
	}
	const summary = briefProjectSummary(record.summary);
	if (summary) lines.push(`  summary: ${summary}`);
	if (record.waitingQuestion) lines.push(`  waiting: ${record.waitingQuestion}`);
	if (record.fit) lines.push(dim(`  fit: ${record.fit.recommendation} (${record.fit.confidence.toFixed(2)})`));
	for (const pending of record.pending)
		lines.push(`  ${formatPending(pending)} — ${dim(requestCommand(record.id, pending))}`);
	return lines.join("\n");
}

function formatPending(request: ProjectPendingRequest): string {
	if (request.kind === "approval") {
		return `approval ${request.key}: ${request.tool ?? "tool"} ${request.argsPreview ?? ""}${request.reason ? ` (${request.reason})` : ""}`;
	}
	return `question ${request.key}: ${request.question ?? ""}`;
}

function requestCommand(projectId: string, request: ProjectPendingRequest): string {
	const args =
		request.kind === "approval" ? `approve ${projectId} ${request.key}` : `answer ${projectId} ${request.key} <text>`;
	return `/project ${args}`;
}

export class ProjectTui {
	private readonly options: ProjectTuiOptions;
	private service?: ProjectService;
	private readonly running = new Map<string, Promise<void>>();

	constructor(options: ProjectTuiOptions) {
		this.options = options;
	}

	private async getService(): Promise<ProjectService> {
		if (!this.service) {
			this.service =
				this.options.createService?.() ??
				(await createProjectService({
					projectsDir: this.options.projectsDir ?? agentProjectsDir(getAgentDir()),
					registry: this.options.session.modelRegistry,
					settings: this.options.settingsManager,
				}));
		}
		return this.service;
	}

	/** The shared ProjectService backing /project and the interactive viewer. */
	async getProjectService(): Promise<ProjectService> {
		return await this.getService();
	}

	/** Running background project ids (for tests). */
	getRunningIds(): string[] {
		return [...this.running.keys()];
	}

	private printPending(projectId: string, request: ProjectPendingRequest): void {
		if (request.kind === "approval") {
			this.options.print(
				`${bold("Project approval needed")} — ${request.tool ?? "tool"} ${request.argsPreview ?? ""}\n${dim(
					`  reason: ${request.reason ?? "requires approval"}\n  ${requestCommand(projectId, request)}   |   /project deny ${projectId} ${request.key}`,
				)}`,
			);
			return;
		}
		this.options.print(
			`${bold("Project question")} — ${request.question ?? ""}\n${dim(`  ${requestCommand(projectId, request)}`)}`,
		);
	}

	/** Create a project from this session's plan/goal/model, start it in the background, and return its id. */
	async createAndRun(goal: string): Promise<{ id?: string; error?: string }> {
		const service = await this.getService();
		try {
			const { record, fit } = await this.createFromGoal(service, goal);
			this.attach(service, record.id);
			this.options.print(formatFit(fit));
			return { id: record.id };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	/** Start or continue a project in the background (viewer action). */
	async runInBackground(projectId: string, prompt?: string): Promise<void> {
		const service = await this.getService();
		if (!service.get(projectId)) throw new Error(`Unknown project "${projectId}"`);
		this.attach(service, projectId, undefined, prompt);
	}

	private async createFromGoal(
		service: ProjectService,
		goal: string,
	): Promise<{ record: ProjectRecord; fit: ProjectFitAssessment }> {
		const model = this.options.session.model;
		if (!model) throw new Error("No model selected; set a model before starting a project.");
		const planPath = this.options.session.getPlanFilePath();
		const plan = existsSync(planPath) ? readFileSync(planPath, "utf-8") : undefined;
		return await service.startFromPlan({
			goal,
			...(plan !== undefined ? { plan } : {}),
			...(plan !== undefined ? { planFile: planPath } : {}),
			cwd: this.options.session.cwd,
			provider: model.provider,
			modelId: model.id,
			thinkingLevel: this.options.session.thinkingLevel as ModelThinkingLevel,
		});
	}

	private attach(service: ProjectService, projectId: string, rounds?: number, prompt?: string): void {
		const existing = this.running.get(projectId);
		if (existing) {
			this.options.print(dim(`Project ${projectId} is already running in this session.`));
			return;
		}
		const promise = (async () => {
			try {
				const result = await service.run(projectId, {
					...(rounds !== undefined ? { maxRounds: rounds } : {}),
					...(prompt !== undefined ? { prompt } : {}),
					onPending: (request) => this.printPending(projectId, request),
				});
				this.options.print(
					dim(
						`[project ${projectId}] ${result.status}${result.finished ? " (finished)" : ""} after ${result.rounds} round(s)`,
					),
				);
				if (result.summary) this.options.print(result.summary);
				if (result.pending.length > 0) {
					this.options.print(
						result.pending
							.map((pending) =>
								dim(`  pending ${pending.kind} ${pending.key}: ${requestCommand(projectId, pending)}`),
							)
							.join("\n"),
					);
				}
			} catch (error) {
				this.options.print(
					errorText(`[project ${projectId}] ${error instanceof Error ? error.message : String(error)}`),
				);
			} finally {
				this.running.delete(projectId);
			}
		})();
		this.running.set(projectId, promise);
		this.options.print(
			dim(`[project ${projectId}] attached — the run continues in the background (open /project to watch).`),
		);
	}

	async handle(arg: string | undefined): Promise<void> {
		const trimmed = (arg ?? "").trim();
		const [verb, ...rest] = trimmed.split(/\s+/).filter(Boolean);
		const service = await this.getService();
		const cwd = this.options.session.cwd;

		if (!verb || verb === "list") {
			const projects = service.list();
			const here = projects.filter((record) => record.cwd === cwd);
			const elsewhere = projects.filter((record) => record.cwd !== cwd);
			if (projects.length === 0) {
				this.options.print(
					dim("No projects yet — /project start <goal> (uses this session's plan file if present)."),
				);
				return;
			}
			const lines = [bold("Durable projects"), ""];
			for (const record of here)
				lines.push(
					`  ${record.id}  [${record.status}]  ${record.title}${record.pending.length > 0 ? `  (${record.pending.length} pending)` : ""}`,
				);
			if (elsewhere.length > 0) {
				lines.push("", dim("Other directories:"));
				for (const record of elsewhere)
					lines.push(dim(`  ${record.id}  [${record.status}]  ${record.title}  (${record.cwd})`));
			}
			lines.push("", dim("  /project status <id> · run <id> · start <goal> · approve <key> · answer <key> <text>"));
			this.options.print(lines.join("\n"));
			return;
		}

		if (verb === "pending") {
			const pending: string[] = [];
			for (const record of service.list()) {
				for (const request of record.pending) pending.push(`  ${record.id}: ${formatPending(request)}`);
			}
			this.options.print(
				pending.length > 0
					? [bold("Pending project requests"), ...pending].join("\n")
					: dim("No pending project requests."),
			);
			return;
		}

		if (verb === "status") {
			const id = rest[0];
			if (!id) {
				this.options.print(errorText("Usage: /project status <id>"));
				return;
			}
			const record = service.get(id);
			this.options.print(record ? formatRecord(record) : errorText(`Unknown project "${id}"`));
			return;
		}

		if (verb === "fit") {
			const planPath = this.options.session.getPlanFilePath();
			const plan = existsSync(planPath) ? readFileSync(planPath, "utf-8") : undefined;
			const goal =
				rest.join(" ") ||
				(plan
					? plan
							.split("\n")
							.find((line) => line.trim())
							?.trim()
					: undefined) ||
				"assess the current plan";
			const fit = await service.assessFit({ goal, ...(plan !== undefined ? { plan } : {}), cwd });
			this.options.print(formatFit(fit));
			return;
		}

		if (verb === "start") {
			const goal = rest.join(" ");
			if (!goal) {
				this.options.print(errorText("Usage: /project start <goal>"));
				return;
			}
			try {
				const { record, fit } = await this.createFromGoal(service, goal);
				const openItems = parsePlanItems(record.plan).filter((item) => !item.done).length;
				this.options.print(
					[
						formatFit(fit),
						`${bold("Started project")} ${record.id} — ${openItems} open plan item${openItems === 1 ? "" : "s"}.`,
						dim(`  Run it with: /project run ${record.id}`),
					].join("\n"),
				);
			} catch (error) {
				this.options.print(errorText(error instanceof Error ? error.message : String(error)));
			}
			return;
		}

		if (verb === "run" || verb === "resume") {
			const ids = rest[0]
				? [rest[0]]
				: service
						.list()
						.filter(
							(record) =>
								record.status === "running" || record.status === "waiting" || record.pending.length > 0,
						)
						.map((record) => record.id);
			if (ids.length === 0) {
				this.options.print(dim("No project to run."));
				return;
			}
			for (const id of ids) {
				if (!service.get(id)) {
					this.options.print(errorText(`Unknown project "${id}"`));
					continue;
				}
				this.attach(service, id);
			}
			return;
		}

		if (verb === "approve" || verb === "deny") {
			const allow = verb === "approve";
			const resolved = await this.resolveKey(service, rest, (id, key) => service.resolvePending(id, key, { allow }));
			if (resolved) this.options.print(`${allow ? "Approved" : "Denied"} ${resolved}`);
			return;
		}

		if (verb === "answer") {
			const [first, second, ...textParts] = rest;
			if (!first || !second || textParts.length === 0) {
				this.options.print(errorText("Usage: /project answer <key> <text>  (or <id> <key> <text>)"));
				return;
			}
			// With three+ tokens this may be <id> <key> <text> or <key> <text...>.
			const withId = service.get(first)?.pending?.some((request) => request.key === second);
			if (withId) {
				const ok = await service.resolvePending(first, second, { text: textParts.join(" ") });
				this.options.print(ok ? `Answered ${second}` : errorText(`No pending request ${second} on ${first}`));
				return;
			}
			const resolved = await this.resolveKey(service, [first], (id, key) =>
				service.resolvePending(id, key, { text: `${second} ${textParts.join(" ")}` }),
			);
			if (resolved) this.options.print(`Answered ${resolved}`);
			return;
		}

		if (verb === "stop") {
			const id = rest[0];
			if (!id) {
				this.options.print(errorText("Usage: /project stop <id>"));
				return;
			}
			this.options.print((await service.stop(id)) ? `Stopped ${id}` : errorText(`Unknown project "${id}"`));
			return;
		}

		if (verb === "remove") {
			const id = rest[0];
			if (!id) {
				this.options.print(errorText("Usage: /project remove <id>"));
				return;
			}
			this.options.print(service.remove(id) ? `Removed ${id}` : errorText(`Unknown project "${id}"`));
			return;
		}

		this.options.print(
			errorText(`Unknown project subcommand "${verb}"`) +
				dim(
					"\n  /project [ui] · list · pending · status <id> · fit · start <goal> · run <id> · resume · approve <key> · deny <key> · answer <key> <text> · stop <id> · remove <id>",
				),
		);
	}

	/** Resolve a pending key with or without an explicit project id. */
	private async resolveKey(
		service: ProjectService,
		rest: string[],
		resolve: (id: string, key: string) => Promise<boolean>,
	): Promise<string | undefined> {
		const [first, second] = rest;
		if (second) {
			if (!(await resolve(first!, second))) return undefined;
			return `${first} ${second}`;
		}
		const key = first;
		if (!key) return undefined;
		for (const record of service.list()) {
			if (record.pending.some((request) => request.key === key)) {
				if (await resolve(record.id, key)) return `${record.id} ${key}`;
			}
		}
		return undefined;
	}
}
