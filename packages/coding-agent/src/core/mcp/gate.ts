/**
 * MCP tool gate — decides which servers' tools may be registered with the session.
 *
 * The extension factory discovers every configured server in the background,
 * often before the session knows what the first request is about. The gate
 * holds those registrations until triage has run, then releases the servers it
 * chose and drops the rest. Tools from a dropped server stay reachable through
 * `mcp_reload` / `mcp_reconnect`; nothing is uninstalled.
 */

import type { McpServerConfig } from "./types.ts";

export interface McpToolGate {
	/** null while triage is pending; a set once decided (empty = keep nothing). */
	selection: Set<string> | null;
	/** Registrations waiting on the selection, keyed by server name. */
	queued: Map<string, () => void>;
	/** Every enabled server, so a pending-free session can release them all. */
	servers: McpServerConfig[];
}

export function createMcpToolGate(servers: McpServerConfig[] = []): McpToolGate {
	return { selection: null, queued: new Map(), servers };
}

/**
 * Queue a registration until the selection is known. Once a selection exists the
 * callback runs immediately when its server was chosen, and is dropped when it
 * was not.
 */
export function offerMcpServerTools(gate: McpToolGate | undefined, serverName: string, register: () => void): void {
	if (!gate) {
		register();
		return;
	}
	const selection = gate.selection;
	if (selection === null) {
		gate.queued.set(serverName, register);
		return;
	}
	if (selection.has(serverName)) register();
}

/** Apply a selection: flush the queued registrations it kept, drop the rest. */
export function applyMcpSelection(gate: McpToolGate, selected: Iterable<string>): void {
	const selection = new Set(selected);
	gate.selection = selection;
	const queued = [...gate.queued.entries()];
	gate.queued.clear();
	for (const [serverName, register] of queued) {
		if (selection.has(serverName)) register();
	}
}

/** Release every configured server — the "triage off" and failure path. */
export function selectAllMcpServers(gate: McpToolGate): void {
	applyMcpSelection(
		gate,
		gate.servers.filter((server) => !server.disabled).map((server) => server.name),
	);
}
