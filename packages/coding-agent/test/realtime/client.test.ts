import { describe, expect, it } from "vitest";
import { pcm16ToBase64 } from "../../src/core/realtime/audio.ts";
import { RealtimeClient, type RealtimeClientEvents } from "../../src/core/realtime/client.ts";
import type { RealtimeConfig, RealtimeTransport } from "../../src/core/realtime/index.ts";

/** A transport that records what the client sends and lets the test push server events. */
class FakeTransport implements RealtimeTransport {
	readonly sent: object[] = [];
	#message: ((data: string) => void) | null = null;
	closed = false;

	send(data: string): void {
		this.sent.push(JSON.parse(data) as object);
	}
	onMessage(handler: ((data: string) => void) | null): void {
		this.#message = handler;
	}
	onClose(): void {}
	onError(): void {}
	close(): void {
		this.closed = true;
	}
	/** Push a server event to the client. */
	emit(event: object): void {
		this.#message?.(JSON.stringify(event));
	}
	types(): string[] {
		return this.sent.map((event) => (event as { type?: string }).type ?? "");
	}
}

function config(overrides: Partial<RealtimeConfig> = {}): RealtimeConfig {
	return {
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		model: "gpt-realtime",
		voice: "alloy",
		credential: "test-key",
		mode: "speech-to-speech",
		...overrides,
	};
}

function setup(
	overrides: Partial<RealtimeConfig> = {},
	events: RealtimeClientEvents = {},
): { client: RealtimeClient; transport: FakeTransport } {
	const transport = new FakeTransport();
	const client = new RealtimeClient({ transport, config: config(overrides), events });
	return { client, transport };
}

describe("RealtimeClient", () => {
	it("opens with session.update and reports ready on session.created", () => {
		const ready: number[] = [];
		const { client, transport } = setup({}, { onReady: () => ready.push(1) });
		client.start();
		expect(client.state).toBe("connecting");
		expect(transport.types()).toEqual(["session.update"]);
		expect((transport.sent[0] as { session: { model: string } }).session.model).toBe("gpt-realtime");
		transport.emit({ type: "session.created" });
		expect(client.state).toBe("ready");
		expect(ready).toEqual([1]);
	});

	it("streams output audio deltas to onAudio as PCM 16-bit", () => {
		const audio: Int16Array[] = [];
		const { client, transport } = setup({}, { onAudio: (samples) => audio.push(samples) });
		client.start();
		transport.emit({ type: "session.created" });
		transport.emit({ type: "response.output_audio.delta", delta: pcm16ToBase64(Int16Array.from([100, -200, 300])) });
		expect(audio.length).toBe(1);
		expect(Array.from(audio[0]!)).toEqual([100, -200, 300]);
	});

	it("accumulates a function call and surfaces it once the arguments are done", () => {
		const calls: { callId: string; name: string; arguments: string }[] = [];
		const { client, transport } = setup({}, { onToolCall: (call) => calls.push(call) });
		client.start();
		transport.emit({ type: "session.created" });
		transport.emit({
			type: "response.output_item.added",
			item: { type: "function_call", call_id: "c1", name: "computer" },
		});
		transport.emit({ type: "response.function_call_arguments.delta", call_id: "c1", delta: '{"act' });
		transport.emit({ type: "response.function_call_arguments.delta", call_id: "c1", delta: 'ion":"click"}' });
		expect(calls).toEqual([]);
		transport.emit({ type: "response.function_call_arguments.done", call_id: "c1", arguments: '{"action":"click"}' });
		expect(calls).toEqual([{ callId: "c1", name: "computer", arguments: '{"action":"click"}' }]);
	});

	it("answers a tool result with function_call_output then response.create", () => {
		const { client, transport } = setup();
		client.start();
		transport.emit({ type: "session.created" });
		client.submitToolResult("c1", '{"ok":true}');
		expect(transport.types()).toEqual(["session.update", "conversation.item.create", "response.create"]);
		const item = (transport.sent[1] as { item: { type: string; call_id: string; output: string } }).item;
		expect(item).toMatchObject({ type: "function_call_output", call_id: "c1", output: '{"ok":true}' });
	});

	it("feeds microphone audio to input_audio_buffer.append", () => {
		const { client, transport } = setup();
		client.start();
		transport.emit({ type: "session.created" });
		client.sendAudio(Int16Array.from([1, 2, 3]));
		expect(transport.types()).toContain("input_audio_buffer.append");
	});

	it("interrupts with response.cancel and a buffer clear", () => {
		const { client, transport } = setup();
		client.start();
		transport.emit({ type: "session.created" });
		client.interrupt();
		expect(transport.types()).toContain("response.cancel");
		expect(transport.types()).toContain("input_audio_buffer.clear");
	});

	it("surfaces the user transcript in agent mode from input transcription", () => {
		const transcripts: string[] = [];
		const { client, transport } = setup({ mode: "agent" }, { onUserTranscript: (text) => transcripts.push(text) });
		client.start();
		transport.emit({ type: "session.created" });
		transport.emit({ type: "conversation.item.input_audio_transcription.completed", transcript: "open the browser" });
		expect(transcripts).toEqual(["open the browser"]);
		// The agent-mode session asked for transcription and no tools.
		const session = (transport.sent[0] as { session: { input_audio_transcription?: unknown; tools?: unknown } })
			.session;
		expect(session.input_audio_transcription).toBeTruthy();
		expect(session.tools).toBeUndefined();
	});

	it("reports a server error and closes cleanly", () => {
		const errors: string[] = [];
		const { client, transport } = setup({}, { onError: (error) => errors.push(error.message) });
		client.start();
		transport.emit({ type: "session.created" });
		transport.emit({ type: "error", error: { code: "rate_limit", message: "slow down" } });
		expect(errors).toEqual(["slow down"]);
		client.close();
		expect(client.state).toBe("closed");
		expect(transport.closed).toBe(true);
	});
});
