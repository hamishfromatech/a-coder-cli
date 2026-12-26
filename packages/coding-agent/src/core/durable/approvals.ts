/**
 * Durable approval gate: a `ToolTask` hook that parks side-effecting coding tool calls until the host answers.
 *
 * The hook sleeps on a typed signal keyed by the tool call id. The host receives a request, shows it to the user, then
 * delivers `{ allow }` through the open durable run handle. A denied or expired call is blocked with the tool result
 * the harness writes for blocks.
 */

import { randomUUID } from "node:crypto";
import type { JsonObject } from "@earendil-works/pi-durable";
import { defineExtension, defineSignal, type Extension, hook, type TaskId, ToolTask } from "@earendil-works/pi-durable";
import { bool, obj, str } from "@earendil-works/pi-schema";

export const DurableApprovalSignal = defineSignal({
	name: "acoder.durable.approval",
	version: 1,
	schema: obj({ allow: bool(), reason: str() }),
});

export interface DurableApprovalRequest {
	readonly id: string;
	readonly toolName: string;
	readonly args: JsonObject;
}

export interface DurableApprovalOptions {
	/** Called once per parked tool call; the host shows the request and later resolves it. */
	readonly request: (request: DurableApprovalRequest) => void;
	/** How long a parked call waits before it is blocked. Defaults to 15 minutes. */
	readonly deadlineMs?: number;
	/** Tool names that never need approval. Defaults to read-only tools. */
	readonly alwaysAllow?: readonly string[];
}

export interface DurableApprovalGate {
	readonly extension: Extension;
	readonly pending: Map<string, { readonly taskId: TaskId; readonly key: string }>;
	readonly requestOf: (id: string) => DurableApprovalRequest | undefined;
}

const DEFAULT_DEADLINE_MS = 15 * 60 * 1000;
const DEFAULT_ALWAYS_ALLOW = ["read"];
const SIDE_EFFECT_TOOLS = new Set(["write", "edit", "bash", "powershell"]);

export function createDurableApprovalGate(options: DurableApprovalOptions): DurableApprovalGate {
	const pending = new Map<string, { taskId: TaskId; key: string }>();
	const requests = new Map<string, DurableApprovalRequest>();
	const alwaysAllow = new Set(options.alwaysAllow ?? DEFAULT_ALWAYS_ALLOW);
	const extension = defineExtension({
		name: "acoder-durable-approvals",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					if (alwaysAllow.has(call.name) || !SIDE_EFFECT_TOOLS.has(call.name)) return undefined;
					const id = call.id === undefined || call.id === "" ? `approval_${randomUUID()}` : call.id;
					const key = DurableApprovalSignal.key(id);
					const state = await api.readSignal(DurableApprovalSignal, id, context);
					const deadline = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
					const until = await api.memo(`acoder.durable.approvals.until.${id}`, api.now() + deadline, context);
					if (state === undefined) {
						const request: DurableApprovalRequest = {
							id,
							toolName: call.name,
							args: call.arguments as JsonObject,
						};
						pending.set(id, { taskId: api.taskId, key: id });
						requests.set(id, request);
						options.request(request);
						return { sleep: { signals: [key], until } };
					}
					pending.delete(id);
					requests.delete(id);
					if (state.kind === "expired") return { block: "Approval deadline passed" };
					return state.value.allow ? undefined : { block: state.value.reason || "Not approved" };
				},
			}),
		],
	});
	return {
		extension,
		pending,
		requestOf: (id) => requests.get(id),
	};
}
