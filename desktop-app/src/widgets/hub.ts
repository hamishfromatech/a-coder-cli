// Local host state for open widget frames: presence, broadcast state/errors and running code in an open frame.

import {
	WIDGET_BRIDGE_CHANNEL,
	WIDGET_ERROR_MAX,
	WIDGET_ERRORS_MAX,
	WIDGET_RUN_CODE_MAX,
	WIDGET_RUN_VALUE_MAX,
	WIDGET_RUN_WAIT_DEFAULT_MS,
	WIDGET_RUN_WAIT_MAX_MS,
	type FrameRunResult,
	type PresentPerson,
	type WidgetHostMessage,
} from "./protocol.ts";

export type WidgetFrameError = {
	readonly version: number;
	readonly kind: string;
	readonly text: string;
	readonly at: number;
};

type FrameRecord = {
	readonly frameId: string;
	readonly widgetId: string;
	readonly version: number;
	readonly name: string;
	readonly person: string | undefined;
	readonly since: number;
	visible: boolean;
	value: unknown;
	readonly post: (message: WidgetHostMessage) => void;
	readonly runs: Map<
		string,
		{ readonly resolve: (result: FrameRunResult) => void; readonly timer: ReturnType<typeof setTimeout> }
	>;
};

export type FrameAttachment = {
	readonly frameId: string;
	readonly detach: () => void;
};

export type WidgetBridgeHubOptions = {
	readonly now?: () => number;
	readonly newFrameId?: () => string;
};

/** Tracks open frames per widget for one desktop renderer. */
export class WidgetBridgeHub {
	readonly #frames = new Map<string, Map<string, FrameRecord>>();
	readonly #states = new Map<string, { readonly revision: number; readonly state: unknown }>();
	readonly #errors = new Map<string, { version: number; errors: WidgetFrameError[] }>();
	readonly #now: () => number;
	readonly #newFrameId: () => string;
	#seq = 0;
	#runSeq = 0;

	constructor(options: WidgetBridgeHubOptions = {}) {
		this.#now = options.now ?? (() => Date.now());
		this.#newFrameId =
			options.newFrameId ?? (() => `frame-${++this.#seq}-${Math.random().toString(36).slice(2, 10)}`);
	}

	attach(input: {
		readonly widgetId: string;
		readonly version: number;
		readonly post: (message: WidgetHostMessage) => void;
		readonly name?: string;
		readonly person?: string;
		readonly visible?: boolean;
	}): FrameAttachment {
		const frameId = this.#newFrameId();
		const record: FrameRecord = {
			frameId,
			widgetId: input.widgetId,
			version: input.version,
			name: input.name ?? "You",
			person: input.person,
			since: this.#now(),
			visible: input.visible ?? true,
			value: null,
			post: input.post,
			runs: new Map(),
		};
		let frames = this.#frames.get(input.widgetId);
		if (frames === undefined) {
			frames = new Map();
			this.#frames.set(input.widgetId, frames);
		}
		frames.set(frameId, record);
		this.#broadcastPresence(input.widgetId);
		return {
			frameId,
			detach: () => {
				const current = this.#frames.get(input.widgetId);
				const found = current?.get(frameId);
				if (found === undefined) return;
				for (const { timer, resolve } of found.runs.values()) {
					clearTimeout(timer);
					resolve({ ok: false, error: "the frame closed" });
				}
				found.runs.clear();
				current?.delete(frameId);
				if (current?.size === 0) this.#frames.delete(input.widgetId);
				this.#broadcastPresence(input.widgetId);
			},
		};
	}

	setPresence(widgetId: string, frameId: string, value: unknown): void {
		const frame = this.#frames.get(widgetId)?.get(frameId);
		if (frame === undefined) return;
		frame.value = value;
		this.#broadcastPresence(widgetId);
	}

	people(widgetId: string, selfFrameId?: string): readonly PresentPerson[] {
		const frames = this.#frames.get(widgetId);
		if (frames === undefined) return [];
		return [...frames.values()]
			.sort((a, b) => a.since - b.since || a.frameId.localeCompare(b.frameId))
			.map((frame) => ({
				frame: frame.frameId,
				name: frame.name,
				...(frame.person === undefined ? {} : { person: frame.person }),
				me: frame.frameId === selfFrameId,
				since: frame.since,
				visible: frame.visible,
				value: frame.value,
			}));
	}

	publishState(widgetId: string, revision: number, state: unknown): void {
		this.#states.set(widgetId, { revision, state });
		const frames = this.#frames.get(widgetId);
		if (frames === undefined) return;
		for (const frame of frames.values()) {
			frame.post({ channel: WIDGET_BRIDGE_CHANNEL, kind: "state", revision, state });
		}
	}

	cachedState(widgetId: string): { readonly revision: number; readonly state: unknown } | undefined {
		return this.#states.get(widgetId);
	}

	sendSent(widgetId: string, frameId: string, id: string, ok: boolean, error?: string): void {
		const frame = this.#frames.get(widgetId)?.get(frameId);
		if (frame === undefined) return;
		if (ok) frame.post({ channel: WIDGET_BRIDGE_CHANNEL, kind: "sent", id, ok: true });
		else frame.post({ channel: WIDGET_BRIDGE_CHANNEL, kind: "sent", id, ok: false, error: error ?? "send refused" });
	}

	sendChanged(widgetId: string, frameId: string, id: string, ok: boolean, revision?: number, error?: string): void {
		const frame = this.#frames.get(widgetId)?.get(frameId);
		if (frame === undefined) return;
		if (ok) {
			frame.post({
				channel: WIDGET_BRIDGE_CHANNEL,
				kind: "changed",
				id,
				ok: true,
				revision: revision ?? this.#states.get(widgetId)?.revision ?? 0,
			});
		} else {
			frame.post({ channel: WIDGET_BRIDGE_CHANNEL, kind: "changed", id, ok: false, error: error ?? "change refused" });
		}
	}

	/** Runs `code` (the body of an async function) in one open frame and waits for its answer. */
	run(
		widgetId: string,
		code: string,
		options: { readonly frameId?: string; readonly waitMs?: number } = {},
	): Promise<FrameRunResult> {
		if (code.length > WIDGET_RUN_CODE_MAX) {
			return Promise.resolve({ ok: false, error: `code is longer than ${WIDGET_RUN_CODE_MAX} characters` });
		}
		const frames = this.#frames.get(widgetId);
		if (frames === undefined || frames.size === 0) {
			return Promise.resolve({ ok: false, error: "the widget has no open frame" });
		}
		const record =
			options.frameId === undefined
				? ([...frames.values()].find((frame) => frame.visible) ?? [...frames.values()][0])
				: frames.get(options.frameId);
		if (record === undefined) {
			return Promise.resolve({ ok: false, error: "the frame is not open" });
		}
		const waitMs = Math.min(
			WIDGET_RUN_WAIT_MAX_MS,
			Math.max(1, options.waitMs ?? WIDGET_RUN_WAIT_DEFAULT_MS),
		);
		this.#runSeq += 1;
		const id = `run-${this.#runSeq}-${this.#now().toString(36)}`;
		return new Promise<FrameRunResult>((resolve) => {
			const timer = setTimeout(() => {
				record.runs.delete(id);
				resolve({ ok: false, error: `no answer within ${waitMs} ms` });
			}, waitMs);
			record.runs.set(id, { resolve, timer });
			record.post({ channel: WIDGET_BRIDGE_CHANNEL, kind: "run", id, code });
		});
	}

	/** Settles a pending `run` with the frame's answer. */
	answerRun(
		widgetId: string,
		frameId: string,
		id: string,
		ok: boolean,
		json?: string,
		error?: string,
	): void {
		const record = this.#frames.get(widgetId)?.get(frameId);
		const pending = record?.runs.get(id);
		if (record === undefined || pending === undefined) return;
		record.runs.delete(id);
		clearTimeout(pending.timer);
		if (!ok) {
			pending.resolve({ ok: false, error: (error ?? "the frame threw").slice(0, WIDGET_ERROR_MAX) });
			return;
		}
		if (json === undefined) {
			pending.resolve({ ok: true, value: undefined });
			return;
		}
		if (json.length > WIDGET_RUN_VALUE_MAX) {
			pending.resolve({ ok: false, error: "the value is larger than 1 MiB of JSON" });
			return;
		}
		try {
			pending.resolve({ ok: true, value: JSON.parse(json) });
		} catch (parseError) {
			pending.resolve({
				ok: false,
				error: `the value is not JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
			});
		}
	}

	recordError(widgetId: string, error: WidgetFrameError): readonly WidgetFrameError[] {
		let stored = this.#errors.get(widgetId);
		if (stored === undefined || stored.version !== error.version) {
			stored = { version: error.version, errors: [] };
			this.#errors.set(widgetId, stored);
		}
		if (!stored.errors.some((item) => item.text === error.text) && stored.errors.length < WIDGET_ERRORS_MAX) {
			stored.errors.push({ ...error, text: error.text.slice(0, WIDGET_ERROR_MAX) });
		}
		return stored.errors;
	}

	errors(widgetId: string): { readonly version: number; readonly errors: readonly WidgetFrameError[] } {
		const stored = this.#errors.get(widgetId);
		return stored === undefined ? { version: 0, errors: [] } : stored;
	}

	#broadcastPresence(widgetId: string): void {
		const frames = this.#frames.get(widgetId);
		if (frames === undefined) return;
		for (const frame of frames.values()) {
			frame.post({
				channel: WIDGET_BRIDGE_CHANNEL,
				kind: "presence",
				people: this.people(widgetId, frame.frameId),
			});
		}
	}
}

export const defaultWidgetBridgeHub = new WidgetBridgeHub();
