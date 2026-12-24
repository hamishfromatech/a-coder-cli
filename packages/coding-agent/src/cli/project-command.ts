/**
 * `a-coder-cli project` — durable project runs from plans.
 *
 * Subcommands:
 *   project fit --plan <file> [--goal "..."]
 *   project start --plan <file> --goal "..." [--run]
 *   project run <id> [--rounds N] [--prompt "..."] [--yes]
 *   project list | status <id> | stop <id> | remove <id>
 *   project approve <id> <key> [--deny]
 *   project answer <id> <key> <text...>
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { getAgentDir } from "../config.ts";
import { AuthStorage } from "../core/auth-storage.ts";
import { ModelRegistry } from "../core/model-registry.ts";
import { scanProjectDaemon } from "../core/project/daemon.ts";
import { parsePlanItems } from "../core/project/plan.ts";
import { agentProjectsDir, createProjectService } from "../core/project/runtime.ts";
import type { ProjectService } from "../core/project/service.ts";
import { briefProjectSummary } from "../core/project/summary.ts";
import type { ProjectEnv, ProjectFitAssessment, ProjectPendingRequest, ProjectRecord } from "../core/project/types.ts";
import { SettingsManager } from "../core/settings-manager.ts";

interface ParsedArgs {
	positionals: string[];
	flags: Map<string, string | true>;
}

const BOOLEAN_FLAGS = new Set(["yes", "deny", "run", "json", "once", "worktree"]);

function parseArgs(args: string[]): ParsedArgs {
	const positionals: string[] = [];
	const flags = new Map<string, string | true>();
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg.startsWith("--")) {
			const name = arg.slice(2);
			if (BOOLEAN_FLAGS.has(name)) {
				flags.set(name, true);
			} else if (i + 1 < args.length) {
				flags.set(name, args[++i]!);
			} else {
				flags.set(name, true);
			}
		} else {
			positionals.push(arg);
		}
	}
	return { positionals, flags };
}

function flagString(parsed: ParsedArgs, name: string): string | undefined {
	const value = parsed.flags.get(name);
	return typeof value === "string" ? value : undefined;
}

function printUsage(): void {
	console.log(`Use \`a-coder-cli project\` with one of:

  a-coder-cli project fit --plan <file> [--goal "..."]      Assess whether a plan needs a durable project
  a-coder-cli project start --plan <file> --goal "..."      Create a durable project from a plan (and --run it)
  a-coder-cli project run <id> [--rounds N] [--prompt ...]  Run/continue a project (--yes approves tool calls)
  a-coder-cli project list                                  List projects
  a-coder-cli project status <id>                           Show a project, budget, usage and pending requests
  a-coder-cli project approve <id> <key> [--deny]           Answer a parked tool approval
  a-coder-cli project answer <id> <key> <text...>           Answer a parked ask_user question
  a-coder-cli project resume [<id>...]                      Resume parked/running projects (approvals & questions)
  a-coder-cli project daemon [--once] [--interval 30]       Watch for interrupted/expired projects and resume them
  a-coder-cli project stop <id>                             Stop a running project (kill switch)
  a-coder-cli project remove <id>                           Delete a project and its durable storage

Options for start/run: --provider <prov> --model <id> [--thinking <level>] [--rounds N] [--yes]
  --worktree               Run tools in an isolated git worktree
  --env daemon             Run tools through the local pi-env daemon
  --ssh <host>             Run tools on another machine over SSH ([--ssh-user] [--ssh-port] [--ssh-cwd] [--ssh-known-hosts])
  --tools codemode         Enable opt-in tool packs (comma-separated)`);
}

function printFit(fit: ProjectFitAssessment): void {
	console.log(
		`Project fit: ${fit.recommendation} (confidence ${fit.confidence.toFixed(2)}, engine ${fit.engine}${fit.model ? `, model ${fit.model}` : ""}, budget ${fit.budgetTier})`,
	);
	console.log(
		`  horizon ${fit.horizon.toFixed(2)} · parallel ${fit.parallelWork.toFixed(2)} · remote ${fit.needsRemoteEnv.toFixed(2)} · checkpoints ${fit.checkpointFrequency.toFixed(2)}`,
	);
	if (fit.reasons.length > 0) console.log(`  reasons: ${fit.reasons.join("; ")}`);
}

function printProject(record: ProjectRecord): void {
	console.log(`${record.id}  ${record.title}  [${record.status}]`);
	console.log(`  goal: ${record.goal}`);
	console.log(`  cwd: ${record.cwd}`);
	console.log(
		`  model: ${record.provider}/${record.modelId}${record.thinkingLevel ? ` (${record.thinkingLevel})` : ""}`,
	);
	if (record.env && record.env.kind !== "local") {
		const detail =
			record.env.kind === "ssh"
				? ` (${record.env.ssh?.host}${record.env.ssh?.remoteCwd ? `:${record.env.ssh.remoteCwd}` : ""})`
				: record.env.kind === "worktree"
					? ` (${record.env.path})`
					: "";
		console.log(`  env: ${record.env.kind}${detail}`);
	}
	if (record.tools && record.tools.length > 0) console.log(`  tools: ${record.tools.join(", ")}`);
	console.log(
		`  budget: maxRounds=${record.budget.maxRounds ?? "-"} maxTokens=${record.budget.maxTokens ?? "-"} maxCostUsd=${record.budget.maxCostUsd ?? "-"}`,
	);
	console.log(
		`  usage: rounds=${record.usage.rounds} tokens=${record.usage.inputTokens + record.usage.outputTokens} cost=$${record.usage.costUsd.toFixed(4)}`,
	);
	const planItems = parsePlanItems(record.plan);
	if (planItems.length > 0) {
		const open = planItems.filter((item) => !item.done);
		console.log(`  plan: ${planItems.length - open.length}/${planItems.length} items done`);
		if (open.length > 0) console.log(`  next: ${open[0]!.text}`);
	}
	const summary = briefProjectSummary(record.summary);
	if (summary) console.log(`  summary: ${summary}`);
	if (record.waitingQuestion) console.log(`  waiting: ${record.waitingQuestion}`);
	for (const pending of record.pending) {
		if (pending.kind === "approval") {
			console.log(
				`  pending approval ${pending.key}: ${pending.tool ?? "tool"} ${pending.argsPreview ?? ""}${pending.reason ? ` (${pending.reason})` : ""}`,
			);
		} else {
			console.log(`  pending question ${pending.key}: ${pending.question ?? ""}`);
		}
	}
	if (record.fit) {
		console.log(`  fit: ${record.fit.recommendation} (confidence ${record.fit.confidence.toFixed(2)})`);
	}
}

async function createRuntime(cwd: string): Promise<{
	agentDir: string;
	service: ProjectService;
	registry: ModelRegistry;
	settings: SettingsManager;
}> {
	const agentDir = getAgentDir();
	const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
	const registry = ModelRegistry.create(authStorage, join(agentDir, "models.json"));
	const settings = SettingsManager.create(cwd, agentDir);
	await registry.refreshDynamicModels().catch(() => undefined);
	const service = await createProjectService({
		projectsDir: agentProjectsDir(agentDir),
		registry,
		settings,
	});
	return { agentDir, service, registry, settings };
}

function resolveModelTarget(
	parsed: ParsedArgs,
	registry: ModelRegistry,
	settings: SettingsManager,
): { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel } {
	const provider = flagString(parsed, "provider") ?? settings.getDefaultProvider();
	const modelId = flagString(parsed, "model") ?? settings.getDefaultModel();
	if (!provider || !modelId) {
		throw new Error(
			"No model: pass --provider <provider> --model <id>, or set defaultProvider/defaultModel in settings.",
		);
	}
	if (!registry.find(provider, modelId)) {
		throw new Error(
			`Model not found: ${provider}/${modelId}. Check auth/available models (a-coder-cli --list-models "${modelId}").`,
		);
	}
	const thinking = flagString(parsed, "thinking");
	return {
		provider,
		modelId,
		...(thinking ? { thinkingLevel: thinking as ModelThinkingLevel } : {}),
	};
}

function parseToolsFlag(parsed: ParsedArgs): string[] | undefined {
	const raw = flagString(parsed, "tools");
	if (!raw) return undefined;
	const tools = raw
		.split(",")
		.map((tool) => tool.trim())
		.filter((tool) => tool.length > 0);
	return tools.length > 0 ? tools : undefined;
}

/** Build the execution environment spec from --worktree / --env / --ssh flags. */
function parseEnvFlags(parsed: ParsedArgs): ProjectEnv | undefined {
	if (parsed.flags.has("worktree")) return { kind: "worktree" };
	const sshHost = flagString(parsed, "ssh");
	if (sshHost) {
		const portRaw = flagString(parsed, "ssh-port");
		const port = portRaw ? Number(portRaw) : undefined;
		return {
			kind: "ssh",
			ssh: {
				host: sshHost,
				...(flagString(parsed, "ssh-user") ? { user: flagString(parsed, "ssh-user")! } : {}),
				...(port !== undefined && Number.isFinite(port) ? { port } : {}),
				...(flagString(parsed, "ssh-cwd") ? { remoteCwd: flagString(parsed, "ssh-cwd")! } : {}),
				...(flagString(parsed, "ssh-known-hosts")
					? { knownHostsFile: flagString(parsed, "ssh-known-hosts")! }
					: {}),
			},
		};
	}
	const env = flagString(parsed, "env");
	if (env === "daemon") return { kind: "daemon" };
	if (env === "local") return { kind: "local" };
	return undefined;
}

function readPlanFile(path: string): string {
	if (!existsSync(path)) throw new Error(`Plan file not found: ${path}`);
	return readFileSync(path, "utf8");
}

async function handlePendingInTerminal(
	service: ProjectService,
	projectId: string,
	request: ProjectPendingRequest,
	options: { yes: boolean; rl?: readline.Interface },
): Promise<void> {
	if (request.kind === "approval") {
		console.log(`\n[project] approval needed: ${request.tool ?? "tool"} ${request.argsPreview ?? ""}`);
		if (request.reason) console.log(`  reason: ${request.reason}`);
		if (options.yes) {
			console.log("  auto-approved (--yes)");
			await service.resolvePending(projectId, request.key, { allow: true });
			return;
		}
		if (!options.rl) {
			console.log(`  answer with: a-coder-cli project approve ${projectId} ${request.key} [--deny]`);
			return;
		}
		const answer = (await options.rl.question(`  Allow? [y/N] `)).trim().toLowerCase();
		await service.resolvePending(projectId, request.key, { allow: answer === "y" || answer === "yes" });
		return;
	}
	console.log(`\n[project] question: ${request.question ?? ""}`);
	if (!options.rl) {
		console.log(`  answer with: a-coder-cli project answer ${projectId} ${request.key} <text>`);
		return;
	}
	const answer = await options.rl.question("  Answer: ");
	await service.resolvePending(projectId, request.key, { text: answer });
}

async function runProjectInTerminal(
	service: ProjectService,
	projectId: string,
	options: { maxRounds?: number; prompt?: string; yes: boolean },
): Promise<number> {
	const usePrompts = !options.yes && process.stdin.isTTY === true;
	const rl = usePrompts ? readline.createInterface({ input: process.stdin, output: process.stdout }) : undefined;
	const handled = new Set<string>();
	const inflight: Promise<void>[] = [];
	try {
		const result = await service.run(projectId, {
			...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
			...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
			onPending: (request) => {
				if (handled.has(request.key)) return;
				handled.add(request.key);
				inflight.push(
					handlePendingInTerminal(service, projectId, request, { yes: options.yes, ...(rl ? { rl } : {}) }),
				);
			},
		});
		await Promise.allSettled(inflight);
		console.log(
			`Project ${projectId}: ${result.status}${result.finished ? " (finished)" : ""} after ${result.rounds} round(s)`,
		);
		if (result.summary) console.log(`Summary: ${result.summary}`);
		if (result.pending.length > 0) {
			for (const pending of result.pending) {
				const command = pending.kind === "approval" ? "approve" : "answer";
				console.log(
					`Pending ${pending.kind} ${pending.key}: a-coder-cli project ${command} ${projectId} ${pending.key}`,
				);
			}
			return 2;
		}
		return result.status === "failed" ? 1 : 0;
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	} finally {
		rl?.close();
	}
}

export async function handleProjectCommand(args: string[]): Promise<boolean> {
	if (args[0] !== "project") return false;
	const parsed = parseArgs(args.slice(1));
	const [subcommand, ...rest] = parsed.positionals;
	const cwd = process.cwd();

	if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
		printUsage();
		return true;
	}

	try {
		switch (subcommand) {
			case "list": {
				const { service } = await createRuntime(cwd);
				const projects = service.list();
				if (projects.length === 0) {
					console.log("No projects.");
					return true;
				}
				for (const record of projects) {
					console.log(
						`${record.id}\t${record.status}\t${record.title}\t${record.provider}/${record.modelId}\trounds=${record.usage.rounds}`,
					);
				}
				return true;
			}
			case "status": {
				const id = rest[0];
				if (!id) {
					console.error("Usage: a-coder-cli project status <id>");
					return true;
				}
				const { service } = await createRuntime(cwd);
				const record = service.get(id);
				if (!record) {
					console.error(`Unknown project "${id}"`);
					return true;
				}
				if (parsed.flags.has("json")) {
					console.log(JSON.stringify(record, null, 2));
				} else {
					printProject(record);
				}
				return true;
			}
			case "fit": {
				const planFile = flagString(parsed, "plan");
				const plan = planFile ? readPlanFile(planFile) : flagString(parsed, "plan-text");
				const goal = flagString(parsed, "goal") ?? "assess this plan";
				const { service } = await createRuntime(cwd);
				const fit = await service.assessFit({ goal, ...(plan !== undefined ? { plan } : {}), cwd });
				if (parsed.flags.has("json")) {
					console.log(JSON.stringify(fit, null, 2));
				} else {
					printFit(fit);
				}
				return true;
			}
			case "start": {
				const planFile = flagString(parsed, "plan");
				const goal = flagString(parsed, "goal");
				if (!goal) {
					console.error('Usage: a-coder-cli project start --plan <file> --goal "..."');
					return true;
				}
				const plan = planFile ? readPlanFile(planFile) : flagString(parsed, "plan-text");
				const { service, registry, settings } = await createRuntime(cwd);
				const target = resolveModelTarget(parsed, registry, settings);
				const envSpec = parseEnvFlags(parsed);
				const tools = parseToolsFlag(parsed);
				const { record, fit } = await service.startFromPlan({
					goal,
					...(plan !== undefined ? { plan } : {}),
					...(planFile ? { planFile } : {}),
					...(flagString(parsed, "title") ? { title: flagString(parsed, "title")! } : {}),
					...(envSpec ? { env: envSpec } : {}),
					...(tools ? { tools } : {}),
					cwd,
					...target,
				});
				if (parsed.flags.has("json")) {
					console.log(JSON.stringify({ record, fit }, null, 2));
				} else {
					printFit(fit);
					console.log(`Started project ${record.id} (${record.title})`);
					if (fit.recommendation !== "long_running_project") {
						console.log(
							"Note: the fit verdict did not recommend a long-running project; you can still run it with `project run`.",
						);
					}
				}
				if (!parsed.flags.has("run")) return true;
				return (
					(await runProjectInTerminal(service, record.id, {
						yes: parsed.flags.has("yes"),
						...(flagString(parsed, "rounds") ? { maxRounds: Number(flagString(parsed, "rounds")) } : {}),
					})) === 0
				);
			}
			case "run": {
				const id = rest[0];
				if (!id) {
					console.error('Usage: a-coder-cli project run <id> [--rounds N] [--prompt "..."] [--yes]');
					return true;
				}
				const { service } = await createRuntime(cwd);
				if (!service.get(id)) {
					console.error(`Unknown project "${id}"`);
					return true;
				}
				const rounds = flagString(parsed, "rounds");
				const ok = await runProjectInTerminal(service, id, {
					yes: parsed.flags.has("yes"),
					...(rounds ? { maxRounds: Number(rounds) } : {}),
					...(flagString(parsed, "prompt") ? { prompt: flagString(parsed, "prompt")! } : {}),
				});
				process.exitCode = ok === 2 ? 2 : ok;
				return true;
			}
			case "approve": {
				const [id, key] = rest;
				if (!id || !key) {
					console.error("Usage: a-coder-cli project approve <id> <key> [--deny]");
					return true;
				}
				const { service } = await createRuntime(cwd);
				const allow = !parsed.flags.has("deny");
				const resolved = await service.resolvePending(id, key, { allow });
				console.log(resolved ? `${allow ? "Approved" : "Denied"} ${key}` : `No pending request ${key} on ${id}`);
				return true;
			}
			case "answer": {
				const [id, key, ...textParts] = rest;
				if (!id || !key || textParts.length === 0) {
					console.error("Usage: a-coder-cli project answer <id> <key> <text...>");
					return true;
				}
				const { service } = await createRuntime(cwd);
				const resolved = await service.resolvePending(id, key, { text: textParts.join(" ") });
				console.log(resolved ? `Answered ${key}` : `No pending request ${key} on ${id}`);
				return true;
			}
			case "daemon": {
				const { service } = await createRuntime(cwd);
				const intervalSec = Math.max(5, Number(flagString(parsed, "interval") ?? "30") || 30);
				const maxRounds = flagString(parsed, "max-rounds") ? Number(flagString(parsed, "max-rounds")) : 1;
				const scan = async (): Promise<void> => {
					await scanProjectDaemon({
						service,
						maxRounds,
						autoApprove: parsed.flags.has("yes"),
						log: (line) => console.log(line),
					});
				};
				if (parsed.flags.has("once")) {
					await scan();
					return true;
				}
				console.log(`[daemon] watching projects every ${intervalSec}s (Ctrl+C to stop)`);
				for (;;) {
					await scan();
					await new Promise((resolve) => setTimeout(resolve, intervalSec * 1000));
				}
			}
			case "resume": {
				const { service } = await createRuntime(cwd);
				const all = service.list();
				const ids =
					rest.length > 0
						? rest
						: all
								.filter(
									(record) =>
										record.status === "running" || record.status === "waiting" || record.pending.length > 0,
								)
								.map((record) => record.id);
				if (ids.length === 0) {
					console.log("No parked or running projects to resume.");
					return true;
				}
				const rounds = flagString(parsed, "rounds");
				let failed = false;
				for (const id of ids) {
					if (!service.get(id)) {
						console.error(`Unknown project "${id}"`);
						failed = true;
						continue;
					}
					console.log(`Resuming ${id}…`);
					const code = await runProjectInTerminal(service, id, {
						yes: parsed.flags.has("yes"),
						...(rounds ? { maxRounds: Number(rounds) } : {}),
					});
					if (code !== 0) failed = true;
				}
				process.exitCode = failed ? 1 : 0;
				return true;
			}
			case "stop": {
				const id = rest[0];
				if (!id) {
					console.error("Usage: a-coder-cli project stop <id>");
					return true;
				}
				const { service } = await createRuntime(cwd);
				console.log((await service.stop(id)) ? `Stopped ${id}` : `Unknown project "${id}"`);
				return true;
			}
			case "remove": {
				const id = rest[0];
				if (!id) {
					console.error("Usage: a-coder-cli project remove <id>");
					return true;
				}
				const { service } = await createRuntime(cwd);
				console.log(service.remove(id) ? `Removed ${id}` : `Unknown project "${id}"`);
				return true;
			}
			default:
				console.error(`Unknown project subcommand "${subcommand}"`);
				printUsage();
				return true;
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
		return true;
	}
}
