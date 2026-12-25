// The widget frame postMessage protocol: every message crosses a trust boundary and is validated here before the host
// uses it.

export const WIDGET_BRIDGE_CHANNEL = "acoder.widget";
export const WIDGET_ERROR_MAX = 2_000;
export const WIDGET_ERRORS_MAX = 20;
export const WIDGET_SEND_MAX = 64 * 1024;
export const WIDGET_PRESENCE_MAX = 4_096;
export const WIDGET_OPS_MAX = 512;
export const WIDGET_RUN_CODE_MAX = 256 * 1024;
export const WIDGET_RUN_VALUE_MAX = 1024 * 1024;
export const WIDGET_RUN_WAIT_DEFAULT_MS = 10_000;
export const WIDGET_RUN_WAIT_MAX_MS = 60_000;

export type WidgetErrorSource = "console" | "uncaught" | "blocked";

export type WidgetBridgeMessage =
	| { readonly kind: "ready" }
	| { readonly kind: "error"; readonly source: WidgetErrorSource; readonly text: string }
	| { readonly kind: "send"; readonly id: string; readonly json: string }
	| { readonly kind: "change"; readonly id: string; readonly ops: readonly unknown[] }
	| { readonly kind: "presence-set"; readonly json: string }
	| {
			readonly kind: "answer";
			readonly id: string;
			readonly ok: boolean;
			readonly json?: string;
			readonly error?: string;
	  };

export type PresentPerson = {
	readonly frame: string;
	readonly name: string;
	readonly person?: string;
	readonly me: boolean;
	readonly since: number;
	readonly visible: boolean;
	readonly value: unknown;
};

export type WidgetHostMessage =
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "state"; readonly revision: number; readonly state: unknown }
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "changed"; readonly id: string; readonly ok: true; readonly revision: number }
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "changed"; readonly id: string; readonly ok: false; readonly error: string }
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "sent"; readonly id: string; readonly ok: true }
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "sent"; readonly id: string; readonly ok: false; readonly error: string }
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "presence"; readonly people: readonly PresentPerson[] }
	| { readonly channel: typeof WIDGET_BRIDGE_CHANNEL; readonly kind: "run"; readonly id: string; readonly code: string };

export type FrameRunResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isId(value: unknown): value is string {
	return typeof value === "string" && value !== "" && value.length <= 64;
}

/** Validates one message from a widget frame; `undefined` for anything malformed or over its bounds. */
export function parseWidgetBridgeMessage(data: unknown): WidgetBridgeMessage | undefined {
	if (!isObject(data) || data.channel !== WIDGET_BRIDGE_CHANNEL) return undefined;
	switch (data.kind) {
		case "ready":
			return { kind: "ready" };
		case "error": {
			if (typeof data.text !== "string" || data.text === "") return undefined;
			const source: WidgetErrorSource =
				data.source === "console" || data.source === "blocked" ? data.source : "uncaught";
			return { kind: "error", source, text: data.text.slice(0, WIDGET_ERROR_MAX) };
		}
		case "send":
			if (!isId(data.id) || typeof data.json !== "string" || data.json === "" || data.json.length > WIDGET_SEND_MAX) {
				return undefined;
			}
			return { kind: "send", id: data.id, json: data.json };
		case "change":
			if (!isId(data.id) || !Array.isArray(data.ops) || data.ops.length === 0 || data.ops.length > WIDGET_OPS_MAX) {
				return undefined;
			}
			return { kind: "change", id: data.id, ops: data.ops };
		case "presence-set":
			if (
				typeof data.json !== "string" ||
				data.json === "" ||
				data.json.length > WIDGET_PRESENCE_MAX
			) {
				return undefined;
			}
			return { kind: "presence-set", json: data.json };
		case "answer": {
			if (!isId(data.id) || typeof data.ok !== "boolean") return undefined;
			if (!data.ok) {
				const error = typeof data.error === "string" ? data.error.slice(0, WIDGET_ERROR_MAX) : "";
				return { kind: "answer", id: data.id, ok: false, error };
			}
			if (data.json === undefined) return { kind: "answer", id: data.id, ok: true };
			if (typeof data.json !== "string" || data.json.length > WIDGET_RUN_VALUE_MAX) {
				return { kind: "answer", id: data.id, ok: false, error: "frame answer is not valid JSON text" };
			}
			return { kind: "answer", id: data.id, ok: true, json: data.json };
		}
		default:
			return undefined;
	}
}
