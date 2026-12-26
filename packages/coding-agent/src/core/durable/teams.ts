/**
 * Agent Teams tools for Durable conversations.
 *
 * The regular `team_create`/`send_message`/`team_delete` tools keep an in-process roster and teammates are spawned as
 * nested agent loops. On the harness a team is a session document: a named roster of teammates, each a long-lived
 * child conversation owned by a background anchor task so it outlives the lead's turns. `team_create` with
 * `teammates` starts each teammate conversation with its first message; `send_message` steers or queues a message to
 * one teammate (or every teammate with `*`); `team_delete` aborts the teammates and clears the roster.
 *
 * Every message to a teammate runs through a background `Reporter` task: it submits the message to the teammate's
 * conversation, waits for the answer, and posts the answer back to the lead as a follow-up input. Tasks are durable,
 * so a report still arrives after a restart, and request ids make a repeated submission return the first one.
 */

import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	type ConversationId,
	configure,
	defineDoc,
	defineExtension,
	defineTask,
	defineTool,
	type Extension,
	type Registry,
	section,
} from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";

/** Name of the teams extension installed into the durable registry. */
export const DURABLE_TEAMS_EXTENSION = "acoder-durable-teams";

/** Tool names installed by the teams extension, in install order. */
export const DURABLE_TEAM_TOOLS = ["team_create", "send_message", "team_delete"] as const;

export type DurableTeamMember = {
	name: string;
	conversationId: number;
	task: string;
	createdAt: number;
};

type DurableTeam = {
	name: string;
	description?: string;
	members: DurableTeamMember[];
	createdAt: number;
};

type TeamDocValue = {
	team: DurableTeam | null;
};

/** The session's active team, if any. Session-scoped so the lead and every teammate share one roster. */
const TeamDoc = defineDoc<TeamDocValue>({
	checkpointWhen: () => false,
	kind: "acoder.coding.team",
	version: 1,
	scope: "session",
	initial: () => ({ team: null }),
});

export interface DurableTeamsInstallation {
	/** Whether the extension was installed; `false` when the session turned it off. */
	readonly installed: boolean;
	/** Names of the tools installed, in install order. */
	readonly toolNames: readonly string[];
}

const NOT_INSTALLED: DurableTeamsInstallation = { installed: false, toolNames: [] };

const LEAD_NAME = "team-lead";

/**
 * A background anchor task that finishes at once. Teammate conversations are owned by it, so the lead's Esc and idle
 * waits stop at the background boundary while the team lives on; `abort({ background: true })` still reaches them.
 */
const Anchor = defineTask<null, { phase: "done" }, null>({
	name: "acoder.durable-team-anchor",
	version: 1,
	initial: () => ({ phase: "done" }),
	phases: {
		done: (_anchor, runtime, taskContext) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), taskContext),
	},
	abort: (_anchor, runtime, taskContext) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext),
});

type ReporterInput = { name: string; conversationId: number; message: string; followUp: boolean; team: string };
type ReporterState = { phase: "deliver" } | { phase: "report"; report?: string };

/**
 * Delivers one message to one teammate and reports the answer back to the lead conversation. Background, so the
 * lead's turn ends while the teammate works; durable, so a restart resumes it from its last checkpoint.
 */
const Reporter = defineTask<ReporterInput, ReporterState, null>({
	name: "acoder.durable-team-reporter",
	version: 1,
	initial: () => ({ phase: "deliver" }),
	phases: {
		deliver: async (reporter, runtime, taskContext) => {
			const { name, conversationId, message, followUp } = reporter.input;
			const teammate = await runtime.conversation(conversationId as ConversationId, taskContext);
			if (teammate === undefined) {
				await runtime.commit(
					() =>
						({
							status: "running",
							checkpoint: {
								phase: "report",
								report: `[teammate ${name} failed: conversation is not available]`,
							},
						}) as const,
					taskContext,
				);
				return;
			}
			const request = { type: "input", content: message, whenBusy: followUp ? "followUp" : "steer" } as const;
			const submission = await teammate.submit({ ...request, requestId: `team:${reporter.id}` }, taskContext);
			const settled = await submission.wait(taskContext);
			await runtime.commit(async (tx) => {
				const next = (report?: string) => ({ status: "running", checkpoint: { phase: "report", report } }) as const;
				if (settled.status === "unanswered") {
					// `aborted`: the teammate was stopped or its message withdrawn; nothing to report.
					return next(settled.reason === "aborted" ? undefined : `[teammate ${name} failed: ${settled.reason}]`);
				}
				if (settled.type !== "input") return next();
				const answer = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0] as AssistantMessage | undefined;
				const text = textOf(answer);
				return next(text === "" ? `[teammate ${name} answered with no text]` : `[teammate ${name}] ${text}`);
			}, taskContext);
		},
		report: async (reporter, runtime, taskContext) => {
			const report = reporter.state.checkpoint.report;
			if (report !== undefined) {
				const lead = await runtime.conversation(runtime.conversationId, taskContext);
				if (lead !== undefined) {
					const input = { type: "input", content: report, whenBusy: "followUp" } as const;
					await lead.submit({ ...input, requestId: `team-report:${reporter.id}` }, taskContext);
				}
			}
			await runtime.commit(
				() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
				taskContext,
			);
		},
	},
	abort: (_reporter, runtime, taskContext) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), taskContext),
});

function textOf(message: AssistantMessage | undefined): string {
	return (message?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/** Copy the roster out of an open document overlay as plain JSON; a settled overlay can no longer be read. */
function cloneTeam(team: DurableTeam): DurableTeam {
	return copyJson(team as unknown as JsonValue, { omitUndefinedProperties: true }) as unknown as DurableTeam;
}

function renderTeam(team: DurableTeam): string {
	const lines = [`Team "${team.name}"${team.description === undefined ? "" : ` — ${team.description}`}`];
	for (const member of team.members) lines.push(`  - ${member.name}: ${member.task}`);
	return lines.join("\n");
}

function textResult(text: string, details: Record<string, JsonValue>, isError = false) {
	return {
		output: [{ type: "text" as const, text }],
		details,
		...(isError ? { isError: true } : {}),
	};
}

function invalidName(name: string): string | undefined {
	if (name.length === 0) return "teammate names must not be empty.";
	if (name === LEAD_NAME || name === "*") return `"${name}" is reserved; pick another teammate name.`;
	return undefined;
}

/**
 * Install the durable `team_create`/`send_message`/`team_delete` tools into `registry`, unless `enabled` is `false`.
 * The extension carries its anchor and reporter tasks, so a report still resumes after a restart once the host
 * installs the extension again.
 */
export function installDurableTeams(registry: Registry, enabled = true): DurableTeamsInstallation {
	if (!enabled) return NOT_INSTALLED;

	const tools = [
		defineTool({
			name: "team_create",
			description:
				"Start an Agent Teams session: the current agent becomes the team lead and each entry in `teammates` starts a long-running teammate conversation with its first task. Teammates keep working in the background and message you when they answer; send them more work with send_message. Only one team can be active at a time — call team_delete first to start over. Prefer plain subagent() for a single short subtask.",
			parameters: obj({
				team_name: str({ description: 'Short human-readable team name (e.g. "refactor-auth").' }),
				description: opt(str({ description: "Optional 1-2 sentence summary of what the team is for." })),
				teammates: opt(
					arr(
						obj({
							name: str({ description: 'Teammate name, e.g. "reader".' }),
							task: str({ description: "The teammate's first task." }),
						}),
						{ description: "Teammates to start with the team." },
					),
				),
			}),
			// A rerun after a crash reports the team it already created instead of creating a second one.
			replay: "safe",
			execute: async (args, api, callContext) => {
				const teamName = args.team_name.trim();
				if (teamName.length === 0) {
					return textResult("'team_name' is required and must be a non-empty string.", {});
				}
				const members: { name: string; task: string }[] = [];
				const seen = new Set<string>();
				for (const candidate of args.teammates ?? []) {
					const name = candidate.name.trim();
					const problem = invalidName(name);
					if (problem !== undefined) return textResult(`Invalid teammate: ${problem}`, {});
					if (seen.has(name)) return textResult(`Duplicate teammate name "${name}".`, {});
					seen.add(name);
					members.push({ name, task: candidate.task });
				}

				const outcome = await api.commit(async (tx) => {
					const doc = await tx.doc(TeamDoc);
					if (doc.team !== null) {
						return { kind: "exists" as const, active: doc.team.name };
					}
					const now = api.now();
					const created: DurableTeamMember[] = [];
					const background = { ownership: { kind: "conversation" }, background: true } as const;
					for (const member of members) {
						const anchor = await tx.createTask(Anchor, null, background);
						const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
						await configure(tx, child.id, {
							extensions: { remove: [teamsExtension] },
							instructions: `You are the teammate "${member.name}" on the team "${teamName}". Work on the tasks the team lead sends you and report your answer as your final reply.`,
						});
						created.push({
							name: member.name,
							conversationId: child.id as number,
							task: member.task,
							createdAt: now,
						});
						// The first task goes through the same reporter as later messages; the report is posted back to
						// this conversation once the teammate answers.
						const input: ReporterInput = {
							name: member.name,
							conversationId: child.id as number,
							message: member.task,
							followUp: false,
							team: teamName,
						};
						await tx.createTask(Reporter, input, background);
					}
					const team: DurableTeam = {
						name: teamName,
						...(args.description === undefined ? {} : { description: args.description }),
						members: created,
						createdAt: now,
					};
					doc.team = team;
					return { kind: "created" as const, team: cloneTeam(team) };
				}, callContext);
				if (outcome.kind === "exists") {
					return textResult(
						`This session is already leading team "${outcome.active}". Call team_delete first to disband it.`,
						{},
						true,
					);
				}
				const names = outcome.team.members.map((member) => member.name);
				const text =
					names.length === 0
						? `Team "${teamName}" created with no teammates. Call team_delete to disband it.`
						: `Team "${teamName}" created — teammate(s): ${names.join(", ")}. They work in the background and report back when they answer.`;
				return textResult(text, {
					team: teamName,
					members: outcome.team.members.map((member) => member.name),
					...(outcome.team.members.length === 1
						? { conversationId: outcome.team.members[0]!.conversationId }
						: {}),
				});
			},
		}),
		defineTool({
			name: "send_message",
			description:
				'Send a message to a teammate of the active team: pass their name, or "*" to message every teammate. A busy teammate is steered mid-answer; an idle one starts a new turn. Each teammate\'s answer is reported back to you.',
			parameters: obj({
				to: str({ description: 'Teammate name, or "*" for every teammate.' }),
				message: str({ description: "Plain text body. Treated as user-side context by the recipient." }),
				summary: opt(str({ description: "Optional 5-10 word preview." })),
				followUp: opt(
					bool({
						description:
							"Queue the message after the teammate's current answer instead of steering it mid-answer.",
					}),
				),
			}),
			// A rerun reuses the reporter task's request id per member, so a teammate still gets the message once.
			replay: "safe",
			execute: async (args, api, callContext) => {
				const to = args.to.trim();
				const outcome = await api.commit(async (tx) => {
					const doc = await tx.doc(TeamDoc);
					const team = doc.team;
					if (team === null) {
						return { kind: "no-team" as const };
					}
					const targets = to === "*" ? team.members : team.members.filter((member) => member.name === to);
					if (targets.length === 0) {
						const known = team.members.map((member) => member.name).join(", ") || "(none)";
						return { kind: "unknown" as const, known };
					}
					const background = { ownership: { kind: "conversation" }, background: true } as const;
					for (const member of targets) {
						const input: ReporterInput = {
							name: member.name,
							conversationId: member.conversationId,
							message: args.message,
							followUp: args.followUp === true,
							team: team.name,
						};
						await tx.createTask(Reporter, input, background);
					}
					return {
						kind: "sent" as const,
						members: targets.map((member) => member.name),
						conversationId: targets.length === 1 ? targets[0]!.conversationId : undefined,
					};
				}, callContext);
				if (outcome.kind === "no-team") {
					return textResult("No team is active. Call team_create first.", {}, true);
				}
				if (outcome.kind === "unknown") {
					return textResult(
						`Unknown teammate "${to}". Teammates: ${outcome.known}. Use "*" to message every teammate.`,
						{},
						true,
					);
				}
				const names = outcome.members.join(", ");
				return textResult(`Message sent to ${names}.`, {
					recipients: outcome.members,
					...(outcome.conversationId === undefined ? {} : { conversationId: outcome.conversationId }),
				});
			},
		}),
		defineTool({
			name: "team_delete",
			description:
				"Disband the active team: stop every teammate (aborting current work and dropping queued messages) and clear the roster. Each teammate conversation stays available but the team is gone, so a new team_create can start.",
			parameters: obj({}),
			replay: "unsafe",
			execute: async (_args, api, callContext) => {
				const team = await api.commit(async (tx) => {
					const doc = await tx.doc(TeamDoc);
					const active = doc.team === null ? undefined : cloneTeam(doc.team);
					doc.team = null;
					return active;
				}, callContext);
				if (team === undefined) {
					return textResult("No team is active.", {}, true);
				}
				for (const member of team.members) {
					const handle = await api.conversation(member.conversationId as ConversationId, callContext);
					await handle?.abort(callContext).catch(() => undefined);
				}
				return textResult(`Team "${team.name}" disbanded (${team.members.length} teammate(s) stopped).`, {
					team: team.name,
				});
			},
		}),
	];

	const teamsExtension: Extension = defineExtension({
		name: DURABLE_TEAMS_EXTENSION,
		tasks: [Anchor, Reporter],
		tools,
		sections: [
			section("team", async (input, renderContext) => {
				const doc = await input.read.snapshot(TeamDoc, renderContext);
				if (doc?.team === null || doc?.team === undefined) return undefined;
				return renderTeam(doc.team);
			}),
		],
	});
	registry.install(teamsExtension);
	return { installed: true, toolNames: [...DURABLE_TEAM_TOOLS] };
}
