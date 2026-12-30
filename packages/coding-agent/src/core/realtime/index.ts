/**
 * The OpenAI Realtime API voice client, shared by the CLI and the platform voice plugin.
 *
 * The isomorphic pieces — {@link RealtimeClient}, the event/config types, the {@link buildSession} payload builder and
 * the PCM/base64 audio helpers — run anywhere. The node transport ({@link createWebSocketTransport}) is the one piece
 * that depends on node `ws`; a browser consumer (the desktop webview) imports the isomorphic modules directly and
 * supplies its own `WebSocket`-backed {@link RealtimeTransport} instead.
 */

export {
	base64ToBytes,
	base64ToPcm16,
	bytesToBase64,
	bytesToPcm16,
	floatToPcm16,
	pcm16ToBase64,
	pcm16ToBytes,
	pcm16ToFloat,
	REALTIME_SAMPLE_RATE,
	resamplePcm16,
} from "./audio.ts";
export {
	RealtimeClient,
	type RealtimeClientEvents,
	type RealtimeClientOptions,
	type RealtimeClientState,
} from "./client.ts";
export { buildSession } from "./session.ts";
export { createWebSocketTransport, type RealtimeTransport, type WebSocketTransportOptions } from "./transport.ts";
export type {
	RealtimeAudioFormat,
	RealtimeClientEvent,
	RealtimeConfig,
	RealtimeInputTranscription,
	RealtimeMode,
	RealtimeProviderKind,
	RealtimeServerEvent,
	RealtimeSession,
	RealtimeTool,
	RealtimeToolCall,
	RealtimeTurnDetection,
} from "./types.ts";
