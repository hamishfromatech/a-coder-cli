import {
	platformChatEnabled,
	platformChatPrompt,
} from "../lib/platform-chat.ts";
import * as rpc from "../lib/rpc.ts";
export type { PlatformWidgetFrame } from "../lib/platform-server.ts";
import {
	platformWidgetChangeState,
	platformWidgetFrame,
	platformWidgetReportError,
	platformWidgetState,
	type PlatformWidgetErrors,
	type PlatformWidgetFrame,
	type PlatformWidgetState,
} from "../lib/platform-server.ts";

export type WidgetSendPayload = {
	readonly widgetId: string;
	readonly widgetName: string;
	readonly version: number;
	readonly json: string;
	readonly value: unknown;
};

export type WidgetApiClient = {
	frame(widgetId: string, version?: number): Promise<PlatformWidgetFrame>;
	state(widgetId: string): Promise<PlatformWidgetState>;
	changeState(widgetId: string, ops: readonly unknown[]): Promise<PlatformWidgetState>;
	reportError?(
		widgetId: string,
		input: { readonly version?: number; readonly kind: string; readonly text: string },
	): Promise<PlatformWidgetErrors>;
	send?(payload: WidgetSendPayload): Promise<void>;
};

/** Formats a widget send as a transcript entry and sends it through the active chat pipeline. */
export async function sendWidgetValue(payload: WidgetSendPayload): Promise<void> {
	const message = `<widget-send widget="${payload.widgetId}" name="${payload.widgetName}" version="${payload.version}">\n${payload.json}\n</widget-send>`;
	window.dispatchEvent(new CustomEvent("a-coder:widget-send", { detail: payload }));
	if (platformChatEnabled()) await platformChatPrompt(message);
	else await rpc.prompt(message);
}

export const defaultWidgetApiClient: WidgetApiClient = {
	frame: platformWidgetFrame,
	state: platformWidgetState,
	changeState: platformWidgetChangeState,
	reportError: platformWidgetReportError,
	send: sendWidgetValue,
};
