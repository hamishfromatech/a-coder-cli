// The desktop webview's realtime transport: a RealtimeTransport (from @earendil-works/a-coder-platform/v1/realtime) over
// the global WebSocket. A browser socket cannot set an `Authorization` header, so the Realtime API authenticates a
// browser client with the short-lived ephemeral key passed as a WebSocket subprotocol
// (`["realtime", "openai-insecure-api-key.<token>"]`). The controller builds those subprotocols from the token the
// server minted; this module only carries the socket.

import type { RealtimeTransport } from "@earendil-works/a-coder-platform/v1/realtime";

export interface BrowserRealtimeTransportOptions {
	/** The socket URL, e.g. `wss://api.openai.com/v1/realtime?model=gpt-realtime`. */
	url: string;
	/** WebSocket subprotocols; the Realtime API reads the ephemeral key from here (see the module comment). */
	protocols?: readonly string[];
}

/** A {@link RealtimeTransport} over the global `WebSocket`. Handlers attach right after construction, before the
 *  socket opens, so the browser's event queue delivers nothing early. */
export function createBrowserRealtimeTransport(options: BrowserRealtimeTransportOptions): RealtimeTransport {
	const socket = new WebSocket(options.url, options.protocols === undefined ? undefined : options.protocols as string[]);
	let message: ((data: string) => void) | null = null;
	let closed: ((info: { code?: number; reason?: string }) => void) | null = null;
	let failed: ((error: unknown) => void) | null = null;
	socket.addEventListener("message", (event: MessageEvent) => {
		message?.(typeof event.data === "string" ? event.data : "");
	});
	socket.addEventListener("close", (event: CloseEvent) => {
		closed?.({ code: event.code, reason: event.reason });
	});
	socket.addEventListener("error", (event: Event) => {
		failed?.(event);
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

/** The subprotocols a browser Realtime client authenticates with: the `realtime` kind plus the ephemeral key. */
export function realtimeSubprotocols(token: string): string[] {
	return token === "" ? ["realtime"] : ["realtime", `openai-insecure-api-key.${token}`];
}