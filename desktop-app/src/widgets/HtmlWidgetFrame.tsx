import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
	WIDGET_BRIDGE_CHANNEL,
	type FrameRunResult,
	type WidgetHostMessage,
} from "./protocol.ts";
import { defaultWidgetBridgeHub, type WidgetBridgeHub } from "./hub.ts";
import {
	defaultWidgetApiClient,
	type WidgetApiClient,
	type WidgetSendPayload,
} from "./client.ts";
import { parseWidgetBridgeMessage } from "./protocol.ts";
import type { PlatformWidgetFrame } from "../lib/platform-server.ts";

export type HtmlWidgetFrameProps = {
	readonly widgetId: string;
	readonly version?: number;
	readonly client?: WidgetApiClient;
	readonly hub?: WidgetBridgeHub;
	readonly onSend?: (payload: WidgetSendPayload) => Promise<void> | void;
	readonly onError?: (error: { readonly version: number; readonly kind: string; readonly text: string }) => void;
	readonly className?: string;
	readonly style?: CSSProperties;
	readonly onRunReady?: (run: (code: string, waitMs?: number) => Promise<FrameRunResult>) => void;
};

/**
 * Renders one widget version in an opaque-origin sandboxed iframe (no allow-same-origin) and connects its `pi` bridge
 * to the server state, transcript sends, presence and error reporting.
 */
export function HtmlWidgetFrame({
	widgetId,
	version,
	client = defaultWidgetApiClient,
	hub = defaultWidgetBridgeHub,
	onSend,
	onError,
	className,
	style,
	onRunReady,
}: HtmlWidgetFrameProps) {
	const [frame, setFrame] = useState<PlatformWidgetFrame | null>(null);
	const [error, setError] = useState<string | null>(null);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const attachmentRef = useRef<ReturnType<WidgetBridgeHub["attach"]> | null>(null);
	const onSendRef = useRef(onSend);
	const onErrorRef = useRef(onError);
	const onRunReadyRef = useRef(onRunReady);
	onSendRef.current = onSend;
	onErrorRef.current = onError;
	onRunReadyRef.current = onRunReady;

	useEffect(() => {
		let cancelled = false;
		setFrame(null);
		setError(null);
		void client
			.frame(widgetId, version)
			.then((loaded) => {
				if (!cancelled) setFrame(loaded);
			})
			.catch((loadError: unknown) => {
				if (!cancelled) setError(loadError instanceof Error ? loadError.message : String(loadError));
			});
		return () => {
			cancelled = true;
		};
	}, [client, widgetId, version]);

	useEffect(() => {
		if (frame === null) return;
		const iframe = iframeRef.current;
		if (iframe === null) return;
		const post = (message: WidgetHostMessage): void => {
			iframe.contentWindow?.postMessage(message, "*");
		};
		const attachment = hub.attach({
			widgetId: frame.widget.id,
			version: frame.version,
			post,
		});
		attachmentRef.current = attachment;
		onRunReadyRef.current?.((code, waitMs) => hub.run(frame.widget.id, code, { frameId: attachment.frameId, waitMs }));
		return () => {
			attachment.detach();
			if (attachmentRef.current === attachment) attachmentRef.current = null;
		};
	}, [frame, hub, widgetId]);

	useEffect(() => {
		if (frame === null) return;
		const currentWidgetId = frame.widget.id;
		const currentVersion = frame.version;
		const onMessage = (event: MessageEvent): void => {
			const iframe = iframeRef.current;
			if (iframe === null || event.source !== iframe.contentWindow) return;
			const message = parseWidgetBridgeMessage(event.data);
			if (message === undefined) return;
			const attachment = attachmentRef.current;
			switch (message.kind) {
				case "ready": {
					void client
						.state(currentWidgetId)
						.then((current) => {
							hub.publishState(currentWidgetId, current.revision, current.state);
						})
						.catch((stateError: unknown) => {
							const text = stateError instanceof Error ? stateError.message : String(stateError);
							onErrorRef.current?.({ version: currentVersion, kind: "uncaught", text });
						});
					break;
				}
				case "error": {
					const report = { version: currentVersion, kind: message.source, text: message.text };
					hub.recordError(currentWidgetId, { ...report, at: Date.now() });
					onErrorRef.current?.(report);
					if (client.reportError !== undefined) {
						void client.reportError(currentWidgetId, report).catch(() => undefined);
					}
					break;
				}
				case "send": {
					if (attachment === null) break;
					let value: unknown;
					try {
						value = JSON.parse(message.json);
					} catch (parseError) {
						hub.sendSent(
							currentWidgetId,
							attachment.frameId,
							message.id,
							false,
							`pi.send value is not JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
						);
						break;
					}
					const payload: WidgetSendPayload = {
						widgetId: currentWidgetId,
						widgetName: frame.widget.name,
						version: currentVersion,
						json: message.json,
						value,
					};
					const deliver = async (): Promise<void> => {
						if (onSendRef.current !== undefined) await onSendRef.current(payload);
						else if (client.send !== undefined) await client.send(payload);
					};
					void deliver()
						.then(() => hub.sendSent(currentWidgetId, attachment.frameId, message.id, true))
						.catch((sendError: unknown) =>
							hub.sendSent(
								currentWidgetId,
								attachment.frameId,
								message.id,
								false,
								sendError instanceof Error ? sendError.message : String(sendError),
							),
						);
					break;
				}
				case "change": {
					if (attachment === null) break;
					const frameId = attachment.frameId;
					void client
						.changeState(currentWidgetId, message.ops)
						.then((next) => {
							hub.publishState(currentWidgetId, next.revision, next.state);
							hub.sendChanged(currentWidgetId, frameId, message.id, true, next.revision);
						})
						.catch((changeError: unknown) => {
							hub.sendChanged(
								currentWidgetId,
								frameId,
								message.id,
								false,
								undefined,
								changeError instanceof Error ? changeError.message : String(changeError),
							);
						});
					break;
				}
				case "presence-set": {
					if (attachment === null) break;
					let value: unknown;
					try {
						value = JSON.parse(message.json);
					} catch {
						break;
					}
					hub.setPresence(currentWidgetId, attachment.frameId, value);
					break;
				}
				case "answer": {
					if (attachment === null) break;
					hub.answerRun(
						currentWidgetId,
						attachment.frameId,
						message.id,
						message.ok,
						message.ok ? message.json : undefined,
						message.ok ? undefined : message.error,
					);
					break;
				}
			}
		};
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, [client, frame, hub]);

	if (error !== null) {
		return (
			<div className={className} style={style} data-widget-id={widgetId} data-widget-error>
				<div className="p-3 text-xs text-pi-error">Widget failed to load: {error}</div>
			</div>
		);
	}
	if (frame === null) {
		return (
			<div className={className} style={style} data-widget-id={widgetId} data-widget-loading>
				<div className="p-3 text-xs text-pi-text-muted">Loading widget…</div>
			</div>
		);
	}
	return (
		<div className={className} style={style} data-widget-id={frame.widget.id} data-widget-version={frame.version}>
			<iframe
				ref={iframeRef}
				title={`Widget: ${frame.widget.name}`}
				sandbox="allow-scripts allow-modals"
				referrerPolicy="no-referrer"
				srcDoc={frame.html}
				className="h-full min-h-[160px] w-full border-0 bg-transparent"
			/>
		</div>
	);
}

export { WIDGET_BRIDGE_CHANNEL };
