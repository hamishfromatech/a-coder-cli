import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	HtmlWidgetFrame,
	WIDGET_BRIDGE_CHANNEL,
	WidgetBridgeHub,
	parseWidgetBridgeMessage,
	type PlatformWidgetFrame,
	type WidgetApiClient,
	type WidgetSendPayload,
} from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) act(() => root.unmount());
	for (const container of containers.splice(0)) container.remove();
});

function mount(node: React.ReactNode): { container: HTMLElement; root: Root } {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	containers.push(container);
	act(() => root.render(node));
	return { container, root };
}

describe("widget bridge protocol", () => {
	it("validates frame messages and clamps untrusted fields", () => {
		expect(parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "ready" })).toEqual({ kind: "ready" });
		expect(parseWidgetBridgeMessage({ channel: "other", kind: "ready" })).toBeUndefined();
		expect(
			parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "error", source: "bogus", text: "x".repeat(3000) }),
		).toEqual({ kind: "error", source: "uncaught", text: "x".repeat(2000) });
		expect(parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "error", text: "" })).toBeUndefined();
		expect(
			parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "change", id: "c1", ops: [] }),
		).toBeUndefined();
		expect(
			parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "change", id: "c1", ops: [["s", ["a"], 1]] }),
		).toEqual({ kind: "change", id: "c1", ops: [["s", ["a"], 1]] });
		expect(
			parseWidgetBridgeMessage({
				channel: WIDGET_BRIDGE_CHANNEL,
				kind: "send",
				id: "s1",
				json: "x".repeat(70_000),
			}),
		).toBeUndefined();
		expect(
			parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "presence-set", json: "{}" }),
		).toEqual({ kind: "presence-set", json: "{}" });
		expect(
			parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "answer", id: "r1", ok: true, json: "[1]" }),
		).toEqual({ kind: "answer", id: "r1", ok: true, json: "[1]" });
		expect(
			parseWidgetBridgeMessage({ channel: WIDGET_BRIDGE_CHANNEL, kind: "answer", id: "r1", ok: false, error: "no" }),
		).toEqual({ kind: "answer", id: "r1", ok: false, error: "no" });
	});
});

describe("WidgetBridgeHub", () => {
	it("tracks presence, broadcasts state and records newest-version errors", () => {
		const hub = new WidgetBridgeHub({ now: () => 1000 });
		const firstPosts: unknown[] = [];
		const secondPosts: unknown[] = [];
		const first = hub.attach({ widgetId: "w1", version: 1, post: (message) => firstPosts.push(message), name: "First" });
		const second = hub.attach({ widgetId: "w1", version: 2, post: (message) => secondPosts.push(message), name: "Second" });
		expect(hub.people("w1", first.frameId)).toEqual([
			expect.objectContaining({ frame: first.frameId, name: "First", me: true }),
			expect.objectContaining({ frame: second.frameId, name: "Second", me: false }),
		]);
		hub.setPresence("w1", first.frameId, { cursor: 4 });
		const lastSecond = secondPosts.at(-1) as { kind: string; people: { frame: string; value: unknown; me: boolean }[] };
		expect(lastSecond.kind).toBe("presence");
		expect(lastSecond.people.find((person) => person.frame === first.frameId)?.value).toEqual({ cursor: 4 });
		expect(lastSecond.people.find((person) => person.frame === second.frameId)?.me).toBe(true);

		hub.publishState("w1", 7, { clicks: 2 });
		expect(firstPosts.at(-1)).toEqual({
			channel: WIDGET_BRIDGE_CHANNEL,
			kind: "state",
			revision: 7,
			state: { clicks: 2 },
		});
		expect(hub.cachedState("w1")).toEqual({ revision: 7, state: { clicks: 2 } });

		hub.recordError("w1", { version: 2, kind: "console", text: "boom", at: 1 });
		hub.recordError("w1", { version: 2, kind: "console", text: "boom", at: 2 });
		expect(hub.errors("w1").errors).toHaveLength(1);
		hub.recordError("w1", { version: 3, kind: "console", text: "new", at: 3 });
		expect(hub.errors("w1")).toEqual({ version: 3, errors: [expect.objectContaining({ text: "new" })] });
		first.detach();
		expect(hub.people("w1")).toHaveLength(1);
		second.detach();
		expect(hub.people("w1")).toEqual([]);
	});

	it("runs code in an open frame, settles answers and times out or closes cleanly", async () => {
		const hub = new WidgetBridgeHub({ now: () => 500 });
		const posts: { kind: string; id?: string; code?: string }[] = [];
		const frame = hub.attach({
			widgetId: "w1",
			version: 1,
			post: (message) => posts.push(message as { kind: string; id?: string; code?: string }),
		});
		const result = hub.run("w1", "return 6 * 7");
		const runMessage = posts.find((message) => message.kind === "run");
		expect(runMessage?.code).toBe("return 6 * 7");
		hub.answerRun("w1", frame.frameId, runMessage?.id ?? "", true, "42");
		await expect(result).resolves.toEqual({ ok: true, value: 42 });

		const thrown = hub.run("w1", "throw new Error('no')");
		const throwMessage = posts.filter((message) => message.kind === "run").at(-1);
		hub.answerRun("w1", frame.frameId, throwMessage?.id ?? "", false, undefined, "Error: no");
		await expect(thrown).resolves.toEqual({ ok: false, error: "Error: no" });

		await expect(hub.run("w1", "return 1", { waitMs: 5 })).resolves.toEqual({
			ok: false,
			error: "no answer within 5 ms",
		});
		await expect(hub.run("missing", "return 1")).resolves.toEqual({
			ok: false,
			error: "the widget has no open frame",
		});

		const pending = hub.run("w1", "return new Promise(() => {})");
		frame.detach();
		await expect(pending).resolves.toEqual({ ok: false, error: "the frame closed" });
	});
});

describe("HtmlWidgetFrame", () => {
	it("sandboxes the frame and bridges state, sends, changes, presence, errors and run", async () => {
		const framePayload: PlatformWidgetFrame = {
			widget: { id: "w1", workspace: "ws", name: "Counter", currentVersion: 1, createdAt: 1, updatedAt: 2 },
			version: 1,
			writtenAt: 2,
			html: "<!doctype html><p>Counter</p>",
			csp: "default-src 'none'",
		};
		const changeState = vi.fn(async () => ({ revision: 3, state: { clicks: 2 } }));
		const reportError = vi.fn(async () => ({ version: 1, errors: [] }));
		const send = vi.fn(async (_payload: WidgetSendPayload) => {});
		const client: WidgetApiClient = {
			frame: vi.fn(async (_id: string, version?: number) => (version === 2 ? { ...framePayload, version: 2, html: "<!doctype html><p>v2</p>" } : framePayload)),
			state: vi.fn(async () => ({ revision: 2, state: { clicks: 1 } })),
			changeState,
			reportError,
			send,
		};
		const hub = new WidgetBridgeHub();
		const onError = vi.fn();
		let runner: ((code: string, waitMs?: number) => Promise<unknown>) | undefined;
		const { container } = mount(
			<HtmlWidgetFrame
				widgetId="w1"
				client={client}
				hub={hub}
				onError={onError}
				onRunReady={(run) => {
					runner = run;
				}}
			/>,
		);
		await vi.waitFor(() => {
			expect(container.querySelector("iframe")).not.toBeNull();
		});
		const iframe = container.querySelector("iframe") as HTMLIFrameElement;
		expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-modals");
		expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
		expect(iframe.getAttribute("srcDoc")).toContain("Counter");
		expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
		const windowOfFrame = iframe.contentWindow as Window;
		const postSpy = vi.fn();
		Object.defineProperty(windowOfFrame, "postMessage", { value: postSpy, configurable: true });

		const dispatchFromFrame = async (data: unknown): Promise<void> => {
			await act(async () => {
				window.dispatchEvent(new MessageEvent("message", { data, source: windowOfFrame }));
				await Promise.resolve();
				await Promise.resolve();
			});
		};

		await dispatchFromFrame({ channel: WIDGET_BRIDGE_CHANNEL, kind: "ready" });
		await vi.waitFor(() => {
			expect(postSpy).toHaveBeenCalledWith(
				{ channel: WIDGET_BRIDGE_CHANNEL, kind: "state", revision: 2, state: { clicks: 1 } },
				"*",
			);
		});

		await dispatchFromFrame({
			channel: WIDGET_BRIDGE_CHANNEL,
			kind: "send",
			id: "s1",
			json: JSON.stringify({ clicked: true }),
		});
		await vi.waitFor(() => {
			expect(send).toHaveBeenCalledWith(
				expect.objectContaining({ widgetId: "w1", widgetName: "Counter", version: 1, json: '{"clicked":true}' }),
			);
		});
		expect(postSpy).toHaveBeenCalledWith(
			{ channel: WIDGET_BRIDGE_CHANNEL, kind: "sent", id: "s1", ok: true },
			"*",
		);

		await dispatchFromFrame({
			channel: WIDGET_BRIDGE_CHANNEL,
			kind: "change",
			id: "c1",
			ops: [["s", ["clicks"], 2]],
		});
		await vi.waitFor(() => {
			expect(changeState).toHaveBeenCalledWith("w1", [["s", ["clicks"], 2]]);
		});
		expect(postSpy).toHaveBeenCalledWith(
			{ channel: WIDGET_BRIDGE_CHANNEL, kind: "state", revision: 3, state: { clicks: 2 } },
			"*",
		);
		expect(postSpy).toHaveBeenCalledWith(
			{ channel: WIDGET_BRIDGE_CHANNEL, kind: "changed", id: "c1", ok: true, revision: 3 },
			"*",
		);

		await dispatchFromFrame({ channel: WIDGET_BRIDGE_CHANNEL, kind: "presence-set", json: '{"cursor":9}' });
		expect(hub.people("w1")[0]?.value).toEqual({ cursor: 9 });

		await dispatchFromFrame({ channel: WIDGET_BRIDGE_CHANNEL, kind: "error", source: "console", text: "boom" });
		expect(reportError).toHaveBeenCalledWith("w1", { version: 1, kind: "console", text: "boom" });
		expect(onError).toHaveBeenCalledWith({ version: 1, kind: "console", text: "boom" });
		expect(hub.errors("w1").errors[0]?.text).toBe("boom");

		expect(runner).toBeDefined();
		const runResult = runner?.("return 42");
		const runMessage = postSpy.mock.calls
			.map((call) => call[0] as { kind?: string; id?: string })
			.find((message) => message.kind === "run");
		expect(runMessage?.id).toBeDefined();
		await dispatchFromFrame({ channel: WIDGET_BRIDGE_CHANNEL, kind: "answer", id: runMessage?.id, ok: true, json: "42" });
		await expect(runResult).resolves.toEqual({ ok: true, value: 42 });

		// A refused state change reaches the frame as an error.
		changeState.mockRejectedValueOnce(new Error("conflict"));
		await dispatchFromFrame({
			channel: WIDGET_BRIDGE_CHANNEL,
			kind: "change",
			id: "c2",
			ops: [["s", ["clicks"], 9]],
		});
		await vi.waitFor(() => {
			expect(postSpy).toHaveBeenCalledWith(
				{ channel: WIDGET_BRIDGE_CHANNEL, kind: "changed", id: "c2", ok: false, error: "conflict" },
				"*",
			);
		});
	});
});
