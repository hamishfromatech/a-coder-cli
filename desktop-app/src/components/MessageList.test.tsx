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
vi.mock("../lib/rpc", () => ({
	fork: vi.fn(),
	rewindToEntry: vi.fn(),
	prompt: vi.fn(),
	getForkMessages: vi.fn(),
}));
const platformMocks = vi.hoisted(() => ({
	enabled: false,
	retry: vi.fn(),
	rewind: vi.fn(),
}));
vi.mock("../lib/platform-chat", () => ({
	platformChatEnabled: () => platformMocks.enabled,
	platformChatRetry: (...args: unknown[]) => platformMocks.retry(...args),
	platformChatRewind: (...args: unknown[]) => platformMocks.rewind(...args),
}));
import { MessageList } from "./MessageList";
import * as rpc from "../lib/rpc";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useSessionViewStore } from "../stores/session-view-store";

const started = 1_700_000_000_000;

const mockedFork = vi.mocked(rpc.fork);
const mockedRewind = vi.mocked(rpc.rewindToEntry);
const mockedPrompt = vi.mocked(rpc.prompt);
const mockedGetForkMessages = vi.mocked(rpc.getForkMessages);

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
	platformMocks.enabled = false;
	platformMocks.retry.mockReset();
	platformMocks.rewind.mockReset();
	vi.clearAllMocks();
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

async function click(element: Element | null | undefined) {
	await act(async () => {
		element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

const sessionFile = "test-session.jsonl";
const workRowKey = `assistant:${started}:work`;
const firstReasoningRowKey = `assistant:${started}:thinking:0`;

function workLog(): HTMLElement | null {
	return container.querySelector<HTMLElement>("[data-work-log]");
}

function logToggle(): HTMLButtonElement | null {
	return workLog()?.querySelector<HTMLButtonElement>("button") ?? null;
}

function reasoningRows(): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>("[data-reasoning-row]"));
}

/** A settled turn folds its work; reasoning only exists inside an open log. */
async function openLog() {
	expect(logToggle()?.getAttribute("aria-expanded")).toBe("false");
	await click(logToggle());
	expect(logToggle()?.getAttribute("aria-expanded")).toBe("true");
}

describe("reasoning rows in the transcript", () => {
	it("gathers reasoning into the work log instead of message order", async () => {
		await render();

		const log = workLog();
		expect(log).not.toBeNull();
		expect(logToggle()?.getAttribute("aria-expanded")).toBe("false");
		// Folded: the bodies are not painted at all.
		expect(reasoningRows()).toHaveLength(0);

		await openLog();

		const rows = reasoningRows();
		expect(rows).toHaveLength(2);
		expect(rows[0].textContent).toContain("Thought for 12s");
		expect(rows[1].textContent).toContain("Thought for 3s");

		// Both rows live inside the log, not as siblings in message order.
		for (const row of rows) expect(workLog()!.contains(row)).toBe(true);
		expect(rows[0].compareDocumentPosition(rows[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		// Prose is outside the fold.
		const prose = Array.from(container.querySelectorAll("*")).find(
			(el) => el.children.length === 0 && el.textContent === "The middle sentence.",
		);
		expect(prose).toBeDefined();
		expect(workLog()!.contains(prose!)).toBe(false);

		// Nothing may offer a copy control on a reasoning row.
		for (const row of rows) {
			expect(row.querySelector('[aria-label*="Copy"]')).toBeNull();
		}
	});

	it("settles a finished block collapsed inside an opened log, and opens it on toggle", async () => {
		await render();
		await openLog();

		const row = reasoningRows()[0];
		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
		expect(row.textContent).not.toContain("First, read the request.");

		await click(row.querySelector("button"));

		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(row.textContent).toContain("First, read the request.");
	});

	it("remembers explicit toggles in the session-view store across a remount", async () => {
		await render();
		await openLog();
		await click(reasoningRows()[0].querySelector("button"));
		expect(reasoningRows()[0].querySelector("button")?.getAttribute("aria-expanded")).toBe("true");

		// Both overrides are stored per session and per row, not in component state.
		const view = useSessionViewStore.getState();
		expect(view.expanded[sessionFile]).toContain(workRowKey);
		expect(view.reasoningExpanded[sessionFile]?.[firstReasoningRowKey]).toBe(true);

		// The streaming row and the committed row are different React trees; the
		// toggles live in the session view store, so a remount must not close them.
		await act(async () => root.unmount());
		root = createRoot(container);
		await render();

		expect(logToggle()?.getAttribute("aria-expanded")).toBe("true");
		expect(reasoningRows()[0].querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(reasoningRows()[0].textContent).toContain("First, read the request.");
	});

	it("opens the log and the row while streaming, and folds both when the stream commits", async () => {
		const live = {
			...assistantMessage(),
			content: [{ type: "thinking", thinking: "tokens arriving", startedAt: started }],
		} as unknown as AssistantMessage;
		useSessionStore.setState({ messages: [], streamingMessage: live, isStreaming: true });

		await render();
		expect(logToggle()?.getAttribute("aria-expanded")).toBe("true");
		expect(reasoningRows()[0].querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(reasoningRows()[0].textContent).toContain("tokens arriving");

		const committed = {
			...live,
			content: [
				{ type: "thinking", thinking: "tokens arriving", startedAt: started, completedAt: started + 4_000 },
			],
		} as unknown as AssistantMessage;
		await act(async () => {
			useSessionStore.setState({ messages: [committed], streamingMessage: null, isStreaming: false });
		});

		// Settled: the log folds to one quiet line and paints no reasoning body.
		expect(logToggle()?.getAttribute("aria-expanded")).toBe("false");
		expect(reasoningRows()).toHaveLength(0);
		expect(container.textContent).not.toContain("tokens arriving");

		await openLog();
		expect(reasoningRows()[0].textContent).toContain("Thought for 4s");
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
		await openLog();

		const rows = reasoningRows();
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

	it("opens the log while streaming and contains the streaming reasoning body", async () => {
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

		expect(logToggle()?.getAttribute("aria-expanded")).toBe("true");
		const row = reasoningRows()[0];
		expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
		expect(row.textContent).toContain("Thinking");
		expect(row.textContent).toContain("tokens arriving");
	});
});

describe("message actions", () => {
	function userMessage() {
		return { role: "user" as const, content: "Retry me", timestamp: started };
	}

	it("retries by rewinding in place, never by forking a session", async () => {
		platformMocks.enabled = false;
		useSessionStore.setState({ messages: [userMessage() as never] });
		mockedGetForkMessages.mockResolvedValue({ messages: [{ entryId: "entry-1", text: "Retry me" }] });
		mockedRewind.mockResolvedValue({ text: "Retry me" });
		mockedPrompt.mockResolvedValue(undefined as never);

		await render();

		const retry = container.querySelector<HTMLButtonElement>('[aria-label="Retry from here"]');
		expect(retry).not.toBeNull();

		// The hidden row is not hit-testable while the message is not hovered.
		const actions = retry!.parentElement!;
		expect(actions.className).toContain("invisible");
		expect(actions.className).toContain("pointer-events-none");

		await act(async () => {
			retry!.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		expect(mockedRewind).toHaveBeenCalledWith("entry-1");
		expect(mockedPrompt).toHaveBeenCalledWith("Retry me");
		expect(mockedFork).not.toHaveBeenCalled();
	});

	it("retries the active platform session by user-message ordinal", async () => {
		platformMocks.enabled = true;
		platformMocks.retry.mockResolvedValue(undefined);
		useSessionStore.setState({
			messages: [
				userMessage() as never,
				assistantMessage(),
				{ role: "user", content: "second", timestamp: started + 1000 } as never,
			],
		});

		await render();
		const retries = container.querySelectorAll<HTMLButtonElement>('[aria-label="Retry from here"]');
		expect(retries).toHaveLength(2);

		await act(async () => {
			retries[1]!.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

		expect(platformMocks.retry).toHaveBeenCalledWith(1, "second");
		expect(mockedRewind).not.toHaveBeenCalled();
		expect(mockedPrompt).not.toHaveBeenCalled();
	});
});
