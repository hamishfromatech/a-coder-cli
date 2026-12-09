/**
 * MCP tool gate — decides which servers' tools may be registered with the session.
 *
 * The extension factory discovers every configured server in the background,
 * often before the session knows what the first request is about. The gate
 * holds those registrations until triage has run, releases the servers it chose,
 * and then freezes: a tool that registers after the prompt was built would land
 * in the tool list near the top of the prompt and invalidate the whole prefix
 * cache, so late arrivals are held back rather than paid for on every turn.
 *
 * An explicit `/mcp reconnect` is the escape — it releases one server past the
 * freeze, because that is a deliberate act.
 */

import type { McpServerConfig } from "./types.ts";

export interface McpToolGate {
	/** null while triage is pending; a set once decided (empty = keep nothing). */
	selection: Set<string> | null;
	/** Registrations waiting on the selection or on a reconnect. */
	queued: Map<string, () => void>;
	/** Every enabled server, so a pending-free session can release them all. */
	servers: McpServerConfig[];
	/** Servers whose discovery has finished, successfully or not. */
	settled: Set<string>;
	/** Servers an explicit reconnect released past the freeze. */
	forced: Set<string>;
	/** Set once the prompt has been built; no automatic registration after it. */
	frozen: boolean;
	/** Resolvers waiting for the selected servers to settle. */
	waiters: Set<() => void>;
}

export function createMcpToolGate(servers: McpServerConfig[] = []): McpToolGate {
	return {
		selection: null,
		queued: new Map(),
		servers,
		settled: new Set(),
		forced: new Set(),
		frozen: false,
		waiters: new Set(),
	};
}

/**
 * Queue a registration until the selection is known. Once a selection exists the
 * callback runs when its server was chosen — unless the gate has frozen, in which
 * case it is held for a reconnect so the prompt prefix stays untouched.
 *
 * A server the selection did not choose keeps its callback queued instead of
 * dropping it: `tool_search` and `/mcp reconnect` exist to attach a server the
 * request did not advertise, and they can only do that if the registration is
 * still there to release. Held callbacks register nothing until they are released.
 */
export function offerMcpServerTools(gate: McpToolGate | undefined, serverName: string, register: () => void): void {
	if (!gate) {
		register();
		return;
	}
	const selection = gate.selection;
	if (selection === null || !selection.has(serverName) || (gate.frozen && !gate.forced.has(serverName))) {
		gate.queued.set(serverName, register);
		return;
	}
	register();
}

/** Apply a selection: flush the queued registrations it kept, hold the rest. */
export function applyMcpSelection(gate: McpToolGate, selected: Iterable<string>): void {
	const selection = new Set(selected);
	gate.selection = selection;
	for (const [serverName, register] of [...gate.queued.entries()]) {
		if (!selection.has(serverName)) continue;
		gate.queued.delete(serverName);
		register();
	}
}

/** Release every configured server — the "triage off" and failure path. */
export function selectAllMcpServers(gate: McpToolGate): void {
	applyMcpSelection(
		gate,
		gate.servers.filter((server) => !server.disabled).map((server) => server.name),
	);
}

/** Record that a server's discovery finished, and wake anyone waiting on it. */
export function markMcpServerSettled(gate: McpToolGate | undefined, serverName: string): void {
	if (!gate) return;
	gate.settled.add(serverName);
	for (const wake of [...gate.waiters]) wake();
}

/**
 * Wait until every named server has settled, or the timeout expires. The timeout
 * exists because a slow server must not hold the first request hostage: after it
 * the gate freezes with whatever registered, and the rest waits for a reconnect.
 */
export function awaitMcpServersSettled(gate: McpToolGate, names: readonly string[], timeoutMs: number): Promise<void> {
	const pending = new Set(names.filter((name) => !gate.settled.has(name)));
	if (pending.size === 0) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const wake = (): void => {
			for (const name of pending) {
				if (gate.settled.has(name)) pending.delete(name);
			}
			if (pending.size > 0) return;
			clearTimeout(timer);
			gate.waiters.delete(wake);
			resolve();
		};
		const timer = setTimeout(
			() => {
				gate.waiters.delete(wake);
				resolve();
			},
			Math.max(0, timeoutMs),
		);
		gate.waiters.add(wake);
	});
}

/** Stop automatic registration for the rest of the session. */
export function freezeMcpGate(gate: McpToolGate): void {
	gate.frozen = true;
}

/** Explicit reconnect: release one server past the freeze and register its tools. */
export function forceMcpServer(gate: McpToolGate, serverName: string): void {
	gate.forced.add(serverName);
	gate.selection?.add(serverName);
	const held = gate.queued.get(serverName);
	if (held) {
		gate.queued.delete(serverName);
		held();
	}
}
