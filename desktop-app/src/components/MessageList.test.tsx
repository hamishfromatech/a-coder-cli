import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";

// The transcript graph reaches the browser store through markdown links, and
// that store binds a Tauri event channel at module load. Stub it so the render
// test stays a pure DOM test.
vi.mock("../stores/browser-store", () => {
	const state = { linkTarget: "cli", openTab: async () => "", openExternal: () => {} };
	const useBrowserStore = (selector?: (value: typeof state) => unknown) =>
		selector ? selector(state) : state;
	useBrowserStore.getState = () => state;
	useBrowserStore.setState = () => state;
	useBrowserStore.subscribe = () => () => {};
	return { useBrowserStore, hydrateLinkTarget: async () => {} };
});
import { MessageList } from "./MessageList";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useSessionViewStore } from "../stores/session-view-store";

const started = 1_700_000_000_000;

function assistantMessage(): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{
				type: "thinking",
				thinking: "First, read the request.",
				startedAt: started,
				completedAt: started + 12_000,
			},
			{ type: "text", text: "The middle sentence." },
			{
				type: "thinking",
				thinking: "Then, check the answer.",
				startedAt: started + 20_000,
				completedAt: started + 23_000,
			},
		],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-test",
		usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3 },
		stopReason: "stop",
		timestamp: started,
		responseId: "response-1",
	} as AssistantMessage;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	useSessionStore.setState({
		messages: [assistantMessage()],
		streamingMessage: null,
		isStreaming: false,
		sessionLoading: false,
		uiRequests: [],
		sessionFile: "test-session.jsonl",
		hasMoreOlder: false,
		loadingOlder: false,
	});
	useSettingsStore.setState({ cliGlobalSettings: { hideThinkingBlock: false } });
	useSessionViewStore.setState({ reasoningExpanded: {}, expanded: {}, scroll: {} });
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

async function render() {
	await act(async () => {
		root.render(<MessageList />);
	});
}

describe("reasoning rows in the transcript", () => {
	it("renders two reasoning rows in message order around the prose", async () => {
		await render();

		const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-reasoning-row]"));
		expect(rows).toHaveLength(2);
		expect(rows[0].textContent).toContain("Thought for 12s");
		expect(rows[1].textContent).toContain("Thought for 3s");

		// Row one precedes the prose, which precedes row two.
		const first = rows[0].compareDocumentPosition(rows[1]);
		expect(first & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const prose = Array.from(container.querySelectorAll("*")).find(
			(el) => el.children.length === 0 && el.textContent === "The middle sentence.",
		);
		expect(prose).toBeDefined();
		expect(rows[0].compareDocumentPosition(prose!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(prose!.compareDocumentPosition(rows[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		// Nothing may offer a copy control on a reasoning row.
		for (const row of rows) {
			expect(row.querySelector('[aria-label*="Copy"]')).toBeNull();
		}
	});

	it("settles a finished block collapsed and opens it on toggle", async () => {
		await render();
		const row = container.querySelector<HTMLElement>("[data-reasoning-row]")!;
		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
		expect(row.textContent).not.toContain("First, read the request.");

		await act(async () => {
			row.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});

		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(row.textContent).toContain("First, read the request.");
	});

	it("keeps an explicit toggle across a remount", async () => {
		await render();
		const row = container.querySelector<HTMLElement>("[data-reasoning-row]")!;
		await act(async () => {
			row.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");

		// The streaming row and the committed row are different React trees; the
		// toggle lives in the session view store, so a remount must not close it.
		await act(async () => root.unmount());
		root = createRoot(container);
		await render();

		const remounted = container.querySelector<HTMLElement>("[data-reasoning-row]")!;
		expect(remounted.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(remounted.textContent).toContain("First, read the request.");
	});

	it("settles collapsed when the live stream commits", async () => {
		const live = {
			...assistantMessage(),
			content: [{ type: "thinking", thinking: "tokens arriving", startedAt: started }],
		} as unknown as AssistantMessage;
		useSessionStore.setState({ messages: [], streamingMessage: live, isStreaming: true });

		await render();
		expect(
			container.querySelector("[data-reasoning-row] button")?.getAttribute("aria-expanded"),
		).toBe("true");

		const committed = {
			...live,
			content: [
				{ type: "thinking", thinking: "tokens arriving", startedAt: started, completedAt: started + 4_000 },
			],
		} as unknown as AssistantMessage;
		await act(async () => {
			useSessionStore.setState({ messages: [committed], streamingMessage: null, isStreaming: false });
		});

		expect(
			container.querySelector("[data-reasoning-row] button")?.getAttribute("aria-expanded"),
		).toBe("false");
		expect(container.textContent).toContain("Thought for 4s");
	});

	it("renders a redacted block as one quiet row with no body or control", async () => {
		const redacted = {
			...assistantMessage(),
			content: [
				{
					type: "thinking",
					thinking: "[Reasoning redacted]",
					thinkingSignature: "opaque",
					redacted: true,
				},
			],
		} as unknown as AssistantMessage;
		useSessionStore.setState({ messages: [redacted], streamingMessage: null, isStreaming: false });

		await render();

		const rows = container.querySelectorAll<HTMLElement>("[data-reasoning-row]");
		expect(rows).toHaveLength(1);
		expect(rows[0].textContent).toContain("Reasoning hidden by provider");
		expect(rows[0].textContent).not.toContain("Reasoning redacted");
		expect(rows[0].querySelector("button")).toBeNull();
	});

	it("renders no reasoning at all when hideThinkingBlock is on", async () => {
		useSettingsStore.setState({ cliGlobalSettings: { hideThinkingBlock: true } });
		await render();
		expect(container.querySelectorAll("[data-reasoning-row]")).toHaveLength(0);
		expect(container.textContent).toContain("The middle sentence.");
	});

	it("renders a live thinking row open with its streaming body", async () => {
		const live = {
			...assistantMessage(),
			// The desktop typechecks against the published pi-ai build, which lags
			// this branch until it is rebuilt; the engine writes these fields.
			content: [{ type: "thinking", thinking: "tokens arriving", startedAt: started }],
		} as unknown as AssistantMessage;
		useSessionStore.setState({
			messages: [],
			streamingMessage: live,
			isStreaming: true,
		});

		await render();

		const row = container.querySelector<HTMLElement>("[data-reasoning-row]")!;
		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(row.textContent).toContain("Thinking");
		expect(row.textContent).toContain("tokens arriving");
	});
});
