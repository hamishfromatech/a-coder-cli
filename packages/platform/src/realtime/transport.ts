/**
 * The realtime transport seam: a thin interface over the WebSocket so the protocol client runs unchanged on node (the
 * CLI, the platform server) and in the browser (the desktop webview).
 *
 * This module is isomorphic — it names the channel, it does not open one. Each surface provides the implementation:
 * the CLI uses the node `ws` factory in `@earendil-works/pi-coding-agent`'s realtime node transport; the webview builds
 * one over the global `WebSocket`. Opening the socket (URL, headers, the ephemeral or API key) is the caller's — this
 * module neither mints nor holds credentials.
 */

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
