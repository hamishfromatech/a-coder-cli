/**
 * The node WebSocket transport for the realtime protocol (`@earendil-works/pi-coding-agent` realtime).
 *
 * The isomorphic client and types live in `@earendil-works/a-coder-platform/v1/realtime`; this is the node half — a
 * {@link RealtimeTransport} over the `ws` package, for the CLI's terminal voice session and any node-side caller. The
 * desktop webview builds its own transport over the global `WebSocket` instead. Opening the socket (URL, the
 * `Authorization` header, the ephemeral or API key) is the caller's: this neither mints nor holds credentials.
 */

import type { RealtimeTransport } from "@earendil-works/a-coder-platform/v1/realtime";
import WebSocket from "ws";

/** Options for {@link createWebSocketTransport}. */
export interface WebSocketTransportOptions {
	/** The socket URL, e.g. `wss://api.openai.com/v1/realtime?model=gpt-realtime`. */
	url: string;
	/** Extra handshake headers, e.g. `Authorization: Bearer <token>`. */
	headers?: Record<string, string>;
}

/**
 * A {@link RealtimeTransport} over node `ws`. The socket opens immediately; the client attaches `onMessage` /
 * `onClose` / `onError` right after construction, before the handshake completes, so no event is missed.
 */
export function createWebSocketTransport(options: WebSocketTransportOptions): RealtimeTransport {
	const socket = new WebSocket(options.url, { headers: options.headers });
	// Each event delegates to a mutable handler the client sets, so replacing a handler never re-binds the socket.
	let message: ((data: string) => void) | null = null;
	let closed: ((info: { code?: number; reason?: string }) => void) | null = null;
	let failed: ((error: unknown) => void) | null = null;
	socket.on("message", (data: WebSocket.RawData) => {
		message?.(data.toString());
	});
	socket.on("close", (code: number, reason: Buffer) => {
		closed?.({ code, reason: reason.toString() });
	});
	socket.on("error", (error: unknown) => {
		failed?.(error);
	});
	return {
		send(data) {
			socket.send(data);
		},
		onMessage(handler) {
			message = handler;
		},
		onClose(handler) {
			closed = handler;
		},
		onError(handler) {
			failed = handler;
		},
		close() {
			socket.close();
		},
	};
}
