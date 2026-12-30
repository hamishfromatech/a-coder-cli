/**
 * The realtime transport: a thin seam over the WebSocket so the protocol client runs unchanged on node (the CLI, the
 * platform server) and in the browser (the desktop webview).
 *
 * The client only ever calls {@link RealtimeTransport.send} and subscribes to messages, close and error. Each surface
 * provides the implementation: the CLI and the platform server use {@link createWebSocketTransport} over node `ws`;
 * the webview builds one over the global `WebSocket`. Opening the socket (URL, headers, the ephemeral or API key) is
 * the caller's — this module neither mints nor holds credentials.
 */

import WebSocket from "ws";

/** A duplex message channel to the realtime endpoint. */
export interface RealtimeTransport {
	/** Send one JSON event. */
	send(data: string): void;
	/** Replace the message handler; it receives the raw JSON text of each server event. */
	onMessage(handler: ((data: string) => void) | null): void;
	/** Replace the close handler. */
	onClose(handler: ((info: { code?: number; reason?: string }) => void) | null): void;
	/** Replace the error handler. */
	onError(handler: ((error: unknown) => void) | null): void;
	/** Close the socket. */
	close(): void;
}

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
