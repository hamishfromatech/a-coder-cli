/**
 * The OpenAI Realtime API voice protocol, shared by the CLI and the platform voice plugin.
 *
 * Isomorphic: {@link RealtimeClient}, the event/config types, the {@link buildSession} payload builder and the
 * PCM/base64 audio helpers run in node and the browser alike. The transport is a seam ({@link RealtimeTransport}); each
 * surface supplies its own (node `ws` for the CLI, the global `WebSocket` for the webview), so nothing here opens a
 * socket or holds a credential.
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
export type { RealtimeTransport } from "./transport.ts";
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
