/**
 * Durable permission gate for project runs.
 *
 * Installed as a durable extension with a `beforeTool` hook: every model-issued
 * tool call passes the static auto-mode policy, then the decision-model
 * permission gate when one is reachable. `allow` / `allow_session` let the call
 * run (session grants become narrow allow rules), `prompt` parks the call until
 * a person approves or denies it through a durable signal, and `deny` blocks it.
 */

import { createHash } from "node:crypto";
import type { DecisionsModel } from "@earendil-works/pi-ai";
import { defineExtension, defineSignal, type Extension, hook, ToolTask } from "@earendil-works/pi-durable";
import { bool, obj as schemaObj } from "@earendil-works/pi-schema";
import type { DecisionGate } from "../decision-gate.ts";
import { classifyToolCallWithDecisionModel, type PermissionGateAction } from "../permission-classifier.ts";
import {
	AUTO_MODE_SAFE_TOOL_NAMES,
	deriveSessionAllowRule,
	resolvePermissionDecision,
	rulesMatch,
} from "../permission-policy.ts";
import type { PermissionPolicyConfig, PermissionRule } from "../settings-manager.ts";
import type { ProjectPendingRequest } from "./types.ts";

/** Signal a parked tool approval is delivered on: `{ allow: boolean }`. */
export const ProjectToolApproval = defineSignal({
	name: "project.tool-approval",
	version: 1,
	schema: schemaObj({ allow: bool() }),
});

const DEFAULT_APPROVAL_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export interface ProjectGateOptions {
	/** Decision gate; when absent the static policy alone decides (prompt parks for approval). */
	readonly gate?: DecisionGate;
	readonly cwd: string;
	/** Static auto-mode policy rules; defaults to `{ softDeny: ["$defaults"] }`. */
	readonly policies?: PermissionPolicyConfig;
	/** Project goal and plan, for the gate's matches-plan judgment. */
	readonly goal: string;
	readonly plan?: string;
	/** Session-scoped grants (e.g. plan allowedPrompts). */
	readonly allowRules?: readonly PermissionRule[];
	/** How long a parked approval waits for a person. Default 24 hours. */
	readonly approvalTimeoutMs?: number;
	/** Called when a call parks for approval (may be called again on every pass). */
	readonly onPending?: (request: ProjectPendingRequest) => void;
	/** Called once a parked approval is resolved (answered or expired). */
	readonly onResolved?: (key: string) => void;
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
		.join(",")}}`;
}

/** Stable key for one approval question: the tool and its canonical arguments. */
export function approvalKey(toolName: string, args: Record<string, unknown> | undefined): string {
	return createHash("sha256")
		.update(`${toolName}\0${canonicalJson(args ?? {})}`)
		.digest("hex")
		.slice(0, 16);
}

function previewArgs(args: Record<string, unknown> | undefined): string {
	try {
		const text = JSON.stringify(args ?? {});
		return text.length > 300 ? `${text.slice(0, 300)}…` : text;
	} catch {
		return "{}";
	}
}

export function createProjectPermissionGate(options: ProjectGateOptions): Extension {
	const sessionRules: string[] = [...(options.allowRules ?? [])];
	const timeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
	const policies: PermissionPolicyConfig = options.policies ?? { softDeny: ["$defaults"] };
	// Reuse the decision model resolved by the gate (cached per target).
	let modelPromise: Promise<DecisionsModel<any> | undefined> | undefined;
	const decisionModel = (): Promise<DecisionsModel<any> | undefined> => {
		if (!options.gate) return Promise.resolve(undefined);
		modelPromise ??= options.gate.resolve();
		return modelPromise;
	};

	return defineExtension({
		name: "project-permission-gate",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					const toolName = call.name;
					const args = (call.arguments ?? {}) as Record<string, unknown>;
					// The project control tools must always work (they only update project state, not the workspace).
					if (toolName === "ask_user" || toolName === "project_update_plan" || toolName === "project_finish") {
						return undefined;
					}
					// Explicit session grants (plan allowedPrompts, earlier allow_session) win.
					if (sessionRules.length > 0 && rulesMatch(sessionRules, toolName, args)) return undefined;

					// `isInteractive: true` turns soft-deny rules into prompts, which this gate parks
					// for approval instead of denying outright.
					const staticDecision = resolvePermissionDecision("auto", toolName, policies, true, args);
					if (staticDecision.decision === "deny") {
						return { block: staticDecision.reason ?? `tool "${toolName}" is denied by policy` };
					}
					// An explicit static allow (an allow rule, read-only tool, default allow without
					// the classifier) passes without a decision-model call.
					const needsGate =
						staticDecision.decision === "prompt" ||
						(staticDecision.decision === "approve" && staticDecision.matchedDefault === true);
					if (!needsGate) return undefined;
					if (staticDecision.decision === "approve" && AUTO_MODE_SAFE_TOOL_NAMES.has(toolName)) return undefined;

					let action: PermissionGateAction | undefined;
					let reason = "no decision model reachable";
					let modelId: string | undefined;
					let detail: string | undefined;
					const model = await decisionModel();
					if (model && options.gate) {
						const outcome = await classifyToolCallWithDecisionModel(options.gate.models, model, {
							toolName,
							args,
							goal: options.goal,
							plan: options.plan,
						});
						if (outcome.ok) {
							action = outcome.verdict.action ?? (outcome.verdict.shouldBlock ? "prompt" : "allow");
							reason = outcome.verdict.reason;
							modelId = outcome.verdict.model;
							detail = `tool=${toolName}${outcome.verdict.risk !== undefined ? ` risk=${outcome.verdict.risk.toFixed(1)}` : ""}${
								outcome.verdict.reversible !== undefined
									? ` reversible=${outcome.verdict.reversible.toFixed(2)}`
									: ""
							}${outcome.verdict.scope !== undefined ? ` scope=${outcome.verdict.scope}` : ""}`;
						}
					}

					if (action === undefined) {
						// No decision model (or it failed): fall back to the static decision:
						// a default allow (matchedDefault) runs, a prompt parks for approval.
						if (staticDecision.decision === "approve" && staticDecision.matchedDefault === true) {
							return undefined;
						}
						action = "prompt";
						reason =
							staticDecision.decision === "prompt"
								? (staticDecision.reason ?? `tool "${toolName}" requires approval`)
								: `tool "${toolName}" requires approval`;
					}

					options.gate?.record({
						use: "permission",
						...(modelId !== undefined ? { model: modelId } : {}),
						engine: model ? "decision" : "local",
						action,
						reason,
						...(detail !== undefined ? { detail } : {}),
					});

					if (action === "allow") return undefined;
					if (action === "allow_session") {
						const rule = deriveSessionAllowRule(toolName, args);
						if (rule !== undefined && !sessionRules.includes(rule)) sessionRules.push(rule);
						return undefined;
					}
					if (action === "deny") return { block: `Auto-mode gate denied ${toolName}: ${reason}` };

					// `prompt`: park the call until a person approves (or the deadline passes).
					const key = approvalKey(toolName, args);
					const state = await api.readSignal(ProjectToolApproval, key, context);
					const until = await api.memo(`project.approval.until.${key}`, api.now() + timeoutMs, context);
					if (state === undefined) {
						options.onPending?.({
							kind: "approval",
							key,
							taskId: Number(api.taskId),
							createdAt: api.now(),
							expiresAt: until,
							tool: toolName,
							argsPreview: previewArgs(args),
							reason,
						});
						return { sleep: { signals: [ProjectToolApproval.key(key)], until } };
					}
					options.onResolved?.(key);
					if (state.kind === "expired") {
						return { block: `No approval for ${toolName} before the deadline` };
					}
					return state.value.allow ? undefined : { block: `User denied ${toolName}` };
				},
			}),
		],
	});
}
