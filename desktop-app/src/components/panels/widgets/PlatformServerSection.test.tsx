import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformInfoMock = vi.fn();
const platformWorkspacesMock = vi.fn();
const platformTurnMock = vi.fn();
const platformTranscriptMock = vi.fn();
const platformSessionsMock = vi.fn();
const platformSessionInfoMock = vi.fn();
const platformSessionStatusMock = vi.fn();
const platformLiveMock = vi.fn();
const platformEntriesMock = vi.fn();
const platformSearchMock = vi.fn();
const platformCompactMock = vi.fn();
const platformCancelCompactionMock = vi.fn();
const platformThingKindsMock = vi.fn();
const platformWorkspaceThingsMock = vi.fn();
const platformCreateWorkspaceMock = vi.fn();
const platformRenameWorkspaceMock = vi.fn();
const platformArchiveWorkspaceMock = vi.fn();
const platformMoveWorkspaceMock = vi.fn();
const platformDeleteWorkspaceMock = vi.fn();
const platformRolesMock = vi.fn();
const platformSetRoleMock = vi.fn();
const openPlatformSessionMock = vi.fn();

vi.mock("../../../lib/platform-server", () => ({
	platformInfo: (...args: unknown[]) => platformInfoMock(...args),
	platformWorkspaces: (...args: unknown[]) => platformWorkspacesMock(...args),
	platformTurn: (...args: unknown[]) => platformTurnMock(...args),
	platformTranscript: (...args: unknown[]) => platformTranscriptMock(...args),
	platformMarkRead: async (id: string) => ({ id, answeredAt: 0, readAt: null, unread: false }),
	platformSessions: (...args: unknown[]) => platformSessionsMock(...args),
	platformSessionInfo: (...args: unknown[]) => platformSessionInfoMock(...args),
	platformSessionStatus: (...args: unknown[]) => platformSessionStatusMock(...args),
	platformLive: (...args: unknown[]) => platformLiveMock(...args),
	platformEntries: (...args: unknown[]) => platformEntriesMock(...args),
	platformSearch: (...args: unknown[]) => platformSearchMock(...args),
	platformCompact: (...args: unknown[]) => platformCompactMock(...args),
	platformCancelCompaction: (...args: unknown[]) => platformCancelCompactionMock(...args),
	platformThingKinds: (...args: unknown[]) => platformThingKindsMock(...args),
	platformWorkspaceThings: (...args: unknown[]) => platformWorkspaceThingsMock(...args),
	platformCreateWorkspace: (...args: unknown[]) => platformCreateWorkspaceMock(...args),
	platformRenameWorkspace: (...args: unknown[]) => platformRenameWorkspaceMock(...args),
	platformArchiveWorkspace: (...args: unknown[]) => platformArchiveWorkspaceMock(...args),
	platformMoveWorkspace: (...args: unknown[]) => platformMoveWorkspaceMock(...args),
	platformDeleteWorkspace: (...args: unknown[]) => platformDeleteWorkspaceMock(...args),
	platformRoles: (...args: unknown[]) => platformRolesMock(...args),
	platformSetRole: (...args: unknown[]) => platformSetRoleMock(...args),
}));

vi.mock("../../../lib/platform-chat", () => ({
	openPlatformSession: (...args: unknown[]) => openPlatformSessionMock(...args),
}));

import { useSettingsStore } from "../../../stores/settings-store";
import { PlatformServerSection } from "./PlatformServerSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("PlatformServerSection", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		platformInfoMock.mockReset();
		platformWorkspacesMock.mockReset();
		platformTurnMock.mockReset();
		platformTranscriptMock.mockReset();
		platformSessionsMock.mockReset();
		platformSessionInfoMock.mockReset();
		platformSessionStatusMock.mockReset();
		platformLiveMock.mockReset();
		platformEntriesMock.mockReset();
		platformSearchMock.mockReset();
		platformCompactMock.mockReset();
		platformCancelCompactionMock.mockReset();
		platformThingKindsMock.mockReset();
		platformWorkspaceThingsMock.mockReset();
		platformCreateWorkspaceMock.mockReset();
		platformRenameWorkspaceMock.mockReset();
		platformArchiveWorkspaceMock.mockReset();
		platformMoveWorkspaceMock.mockReset();
		platformDeleteWorkspaceMock.mockReset();
		platformRolesMock.mockReset();
		platformSetRoleMock.mockReset();
		openPlatformSessionMock.mockReset();
		platformSessionsMock.mockResolvedValue([]);
		platformWorkspacesMock.mockResolvedValue([]);
		platformThingKindsMock.mockResolvedValue([]);
		platformWorkspaceThingsMock.mockResolvedValue([]);
		platformCreateWorkspaceMock.mockResolvedValue({ id: "w9" });
		platformRenameWorkspaceMock.mockResolvedValue(undefined);
		platformArchiveWorkspaceMock.mockResolvedValue(undefined);
		platformMoveWorkspaceMock.mockResolvedValue(undefined);
		platformDeleteWorkspaceMock.mockResolvedValue(undefined);
		platformRolesMock.mockResolvedValue([]);
		platformSetRoleMock.mockResolvedValue(undefined);
		platformSessionInfoMock.mockResolvedValue({
			model: "claude-test",
			cwd: "/tmp/workspace",
			entries: 7,
			input: 120,
			output: 30,
			totalTokens: 150,
			cost: 0.0123,
			compaction: [],
		});
		platformSessionStatusMock.mockResolvedValue({
			loaded: true,
			sessionFile: "/tmp/a-coder/sessions/s1.jsonl",
			cwd: "/tmp/workspace",
			messages: 4,
			streaming: false,
			model: "claude-test",
		});
		platformLiveMock.mockResolvedValue({ seq: 12, events: [], approvals: [] });
		platformEntriesMock.mockResolvedValue({ items: [], more: false });
		platformSearchMock.mockResolvedValue({ query: "", hits: [], more: false });
		platformCompactMock.mockResolvedValue({ status: "completed" });
		platformCancelCompactionMock.mockResolvedValue(true);
		useSettingsStore.setState({ platformChat: false });
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	function buttonByText(text: string): HTMLButtonElement | undefined {
		return Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === text,
		);
	}

	it("shows the connected server and its workspaces", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
			lastApply: { seq: 3, trigger: "plugin off" },
		});
		platformWorkspacesMock.mockResolvedValue([
			{ id: "w1", kind: "acoder.coding.project", name: "Demo project", parent: "", path: "/w1", private: false, createdAt: 1 },
		]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		expect(platformInfoMock).toHaveBeenCalledTimes(1);
		expect(container.textContent).toContain("Connected");
		expect(container.textContent).toContain("http://127.0.0.1:4931");
		expect(container.textContent).toContain("Demo project");
		expect(container.textContent).toContain("plugin off");
		expect(container.textContent).toContain("#3");
	});

	it("explains how to start the server when none is found", async () => {
		platformInfoMock.mockResolvedValue({
			found: false,
			dataDir: "/tmp/a-coder",
			url: null,
			healthy: false,
			error: "no platform server found (no /tmp/a-coder/server.json; start one with `a-coder server`)",
		});
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		expect(container.textContent).toContain("Not connected");
		expect(container.textContent).toContain("No local platform server found.");
		expect(platformWorkspacesMock).not.toHaveBeenCalled();
	});

	it("runs a smoke prompt through the session worker and lists its transcript", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformWorkspacesMock.mockResolvedValue([]);
		platformTurnMock.mockResolvedValue({ reply: "Echo: hi", messages: 2, sessionFile: "/tmp/a-coder/sessions/desktop.jsonl" });
		platformTranscriptMock.mockResolvedValue([
			{ role: "user", text: "hi" },
			{ role: "assistant", text: "Echo: hi" },
		]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		const prompt = container.querySelector<HTMLInputElement>('input[aria-label="Prompt"]');
		expect(prompt).not.toBeNull();
		act(() => setInputValue(prompt!, "hi"));
		const form = container.querySelector("form");
		expect(form).not.toBeNull();
		await act(async () => {
			form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(platformTurnMock).toHaveBeenCalledWith("desktop", "hi");
		expect(platformTranscriptMock).toHaveBeenCalledWith("desktop");
		expect(container.textContent).toContain("Echo: hi");
		expect(container.textContent).toContain("assistant");
	});

	it("lists platform sessions and opens one into platform chat", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformSessionsMock.mockResolvedValue([
			{
				id: "s1",
				sessionFile: "/tmp/a-coder/sessions/s1.jsonl",
				name: "Fix login",
				cwd: "/tmp/workspace",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: 1767225600000,
				messageCount: 4,
			},
		]);
		openPlatformSessionMock.mockResolvedValue(true);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		expect(container.textContent).toContain("Fix login");
		expect(container.textContent).toContain("4 msg");
		const openButton = Array.from(container.querySelectorAll("button")).find((button) =>
			button.textContent?.includes("Open"),
		);
		expect(openButton).not.toBeUndefined();
		await act(async () => {
			openButton!.click();
		});
		expect(openPlatformSessionMock).toHaveBeenCalledWith("s1", "Fix login");
		expect(useSettingsStore.getState().platformChat).toBe(true);
	});

	it("toggles the platform-chat local preference", async () => {
		platformInfoMock.mockResolvedValue({
			found: false,
			dataDir: "/tmp/a-coder",
			url: null,
			healthy: false,
			error: "no server",
		});
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		const toggle = container.querySelector<HTMLButtonElement>("#platform-chat-enable");
		expect(toggle).not.toBeNull();
		expect(useSettingsStore.getState().platformChat).toBe(false);
		act(() => toggle!.click());
		expect(useSettingsStore.getState().platformChat).toBe(true);
	});

	async function renderWithSession(): Promise<void> {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformSessionsMock.mockResolvedValue([
			{
				id: "s1",
				sessionFile: "/tmp/a-coder/sessions/s1.jsonl",
				name: "Fix login",
				cwd: "/tmp/workspace",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: 1767225600000,
				messageCount: 4,
			},
		]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
	}

	it("shows the active session info", async () => {
		await renderWithSession();
		expect(platformSessionInfoMock).toHaveBeenCalledWith("s1");
		expect(container.textContent).toContain("claude-test");
		expect(container.textContent).toContain("/tmp/workspace");
		expect(container.textContent).toContain("120 in · 30 out · 150 total");
		expect(container.textContent).toContain("$0.0123");
		expect(container.textContent).toContain("Fix login");
	});

	it("shows diagnostics and a running compaction with its cancel control", async () => {
		platformSessionInfoMock.mockResolvedValue({
			model: "claude-test",
			cwd: "/tmp/workspace",
			entries: 7,
			input: 120,
			output: 30,
			totalTokens: 150,
			cost: 0.0123,
			compaction: [{ taskId: "t1", trigger: "threshold", blocking: false, attempt: 2 }],
		});
		platformLiveMock.mockResolvedValue({
			seq: 12,
			events: [],
			approvals: [{ id: "a1", toolName: "bash", reason: "run", args: "{}" }],
		});
		await renderWithSession();
		expect(platformSessionStatusMock).toHaveBeenCalledWith("s1");
		expect(platformLiveMock).toHaveBeenCalledWith("s1", 0, 0);
		expect(container.textContent).toContain("loaded · claude-test");
		expect(container.textContent).toContain("/tmp/a-coder/sessions/s1.jsonl");
		expect(container.textContent).toContain("seq 12 · 1 pending approval");
		expect(container.textContent).toContain("threshold attempt 2");
		const cancelButton = buttonByText("Cancel compaction");
		expect(cancelButton).not.toBeUndefined();
		await act(async () => {
			cancelButton!.click();
		});
		expect(platformCancelCompactionMock).toHaveBeenCalledWith("s1");
	});

	it("shows the last compaction failure", async () => {
		platformSessionInfoMock.mockResolvedValue({
			model: "claude-test",
			cwd: "/tmp/workspace",
			entries: 7,
			input: 120,
			output: 30,
			totalTokens: 150,
			cost: 0.0123,
			compaction: [],
			compactionFailure: { taskId: "t9", trigger: "manual", error: "summarizer exploded" },
		});
		await renderWithSession();
		expect(container.textContent).toContain("last failure (manual): summarizer exploded");
	});

	it("pages transcript entries and searches the session transcript", async () => {
		platformEntriesMock.mockImplementation(async (_id: string, query: { minEntry?: number }) =>
			query.minEntry === undefined
				? {
						items: [
							{ id: "21", kind: "pi.assistant", text: "newer answer" },
							{ id: "22", kind: "pi.user", text: "newest ask" },
						],
						more: true,
					}
				: {
						items: [
							{ id: "19", kind: "pi.user", text: "older question" },
							{ id: "20", kind: "pi.assistant", text: "older answer" },
						],
						more: false,
					},
		);
		platformSearchMock.mockResolvedValue({
			query: "deploy",
			hits: [
				{
					sessionId: "s1",
					line: 4,
					role: "assistant",
					text: "The deployment succeeded",
					snippet: "deployment succeeded",
				},
			],
			more: false,
		});
		await renderWithSession();
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(platformEntriesMock).toHaveBeenCalledWith("s1", { limit: 20 });
		expect(container.textContent).toContain("newer answer");
		expect(container.textContent).toContain("newest ask");
		const loadOlder = buttonByText("Load older");
		expect(loadOlder).not.toBeUndefined();
		await act(async () => {
			loadOlder!.click();
		});
		expect(platformEntriesMock).toHaveBeenCalledWith("s1", { minEntry: 20, limit: 20 });
		const entryText = container.textContent ?? "";
		expect(entryText).toContain("older question");
		expect(entryText.indexOf("older question")).toBeLessThan(entryText.indexOf("newer answer"));
		expect(buttonByText("Load older")).toBeUndefined();

		const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="Search this transcript"]');
		expect(searchInput).not.toBeNull();
		await act(async () => {
			setInputValue(searchInput!, "deploy");
		});
		const form = searchInput!.closest("form");
		await act(async () => {
			form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		expect(platformSearchMock).toHaveBeenCalledWith("deploy", { session: "s1", limit: 20 });
		expect(container.textContent).toContain("deployment succeeded");
		expect(container.textContent).toContain("line 4 · assistant");
	});

	it("compacts the active session and shows the status inline", async () => {
		platformCompactMock.mockResolvedValue({ status: "completed", entryId: "e1" });
		await renderWithSession();
		const compactButton = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === "Compact",
		);
		expect(compactButton).not.toBeUndefined();
		await act(async () => {
			compactButton!.click();
		});
		expect(platformCompactMock).toHaveBeenCalledWith("s1");
		expect(container.textContent).toContain("Compact: completed");
	});

	it("cancels a running compaction from the session panel", async () => {
		let resolveCompact!: (value: { status: string }) => void;
		platformCompactMock.mockReturnValue(
			new Promise((resolve) => {
				resolveCompact = resolve;
			}),
		);
		platformCancelCompactionMock.mockResolvedValue(true);
		await renderWithSession();
		const compactButton = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === "Compact",
		);
		expect(compactButton).not.toBeUndefined();
		await act(async () => {
			compactButton!.click();
		});
		const cancelButton = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === "Cancel compaction",
		);
		expect(cancelButton).not.toBeUndefined();
		await act(async () => {
			cancelButton!.click();
		});
		expect(platformCancelCompactionMock).toHaveBeenCalledWith("s1");
		await act(async () => {
			resolveCompact({ status: "aborted" });
		});
		expect(container.textContent).toContain("Compact: aborted");
	});

	it("shows an unsupported compact status without failing", async () => {
		platformCompactMock.mockResolvedValue({ status: "unsupported" });
		await renderWithSession();
		const compactButton = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === "Compact",
		);
		await act(async () => {
			compactButton!.click();
		});
		expect(container.textContent).toContain("Compact: unsupported");
	});

	it("reports a compact failure inline", async () => {
		platformCompactMock.mockRejectedValue(new Error("compact exploded"));
		await renderWithSession();
		const compactButton = Array.from(container.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === "Compact",
		);
		await act(async () => {
			compactButton!.click();
		});
		expect(container.textContent).toContain("compact exploded");
	});

	it("hints when there is no active session and no session info", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformSessionsMock.mockResolvedValue([]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		expect(container.textContent).toContain("No active platform session");
		expect(platformSessionInfoMock).not.toHaveBeenCalled();
	});

	it("shows a muted hint when session info cannot be read", async () => {
		platformSessionInfoMock.mockRejectedValue(new Error("info unavailable"));
		await renderWithSession();
		expect(container.textContent).toContain("Could not read session info: info unavailable");
		expect(container.textContent).toContain("Compact");
	});

	it("creates a workspace through the New form", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformThingKindsMock.mockResolvedValue([
			{ name: "acoder.coding.project", title: "Project", workspace: true, leaf: false, agent: false, ticks: [] },
		]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		const newButton = buttonByText("New");
		expect(newButton).not.toBeUndefined();
		await act(async () => {
			newButton!.click();
		});
		const nameInput = container.querySelector<HTMLInputElement>('input[aria-label="Name for the new workspace"]');
		expect(nameInput).not.toBeNull();
		act(() => setInputValue(nameInput!, "Second project"));
		const createButton = buttonByText("Create");
		expect(createButton).not.toBeUndefined();
		await act(async () => {
			createButton!.click();
		});
		expect(platformCreateWorkspaceMock).toHaveBeenCalledWith({
			kind: "acoder.coding.project",
			name: "Second project",
		});
		expect(platformWorkspacesMock).toHaveBeenCalledTimes(2);
	});

	it("archives a workspace", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformWorkspacesMock.mockResolvedValue([
			{ id: "w1", kind: "acoder.coding.project", name: "Demo project", parent: "", path: "/w1", private: false, createdAt: 1, archived: false },
		]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		const archiveButton = container.querySelector<HTMLButtonElement>('button[aria-label="Archive Demo project"]');
		expect(archiveButton).not.toBeUndefined();
		await act(async () => {
			archiveButton!.click();
		});
		expect(platformArchiveWorkspaceMock).toHaveBeenCalledWith("w1", true);
		expect(platformWorkspacesMock).toHaveBeenCalledTimes(2);
	});

	it("grants and revokes roles from the expanded workspace panel", async () => {
		platformInfoMock.mockResolvedValue({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		platformWorkspacesMock.mockResolvedValue([
			{ id: "w1", kind: "acoder.coding.project", name: "Demo project", parent: "", path: "/w1", private: false, createdAt: 1 },
		]);
		platformRolesMock.mockResolvedValue([{ at: "w1", party: "person:alice", role: "editor" }]);
		await act(async () => {
			root.render(<PlatformServerSection />);
		});
		const expandButton = container.querySelector<HTMLButtonElement>('button[aria-label="Open Demo project details"]');
		expect(expandButton).not.toBeUndefined();
		await act(async () => {
			expandButton!.click();
		});
		expect(platformRolesMock).toHaveBeenCalledWith("w1");
		expect(container.textContent).toContain("person:alice");
		expect(container.textContent).toContain("editor");
		const partyInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Party to grant a role at Demo project"]',
		);
		expect(partyInput).not.toBeNull();
		act(() => setInputValue(partyInput!, "person:bob"));
		const grantButton = buttonByText("Grant");
		expect(grantButton).not.toBeUndefined();
		await act(async () => {
			grantButton!.click();
		});
		expect(platformSetRoleMock).toHaveBeenCalledWith("w1", "person:bob", "viewer");
		const revokeButton = buttonByText("Revoke");
		expect(revokeButton).not.toBeUndefined();
		await act(async () => {
			revokeButton!.click();
		});
		expect(platformSetRoleMock).toHaveBeenCalledWith("w1", "person:alice", "none");
		expect(platformRolesMock).toHaveBeenCalledTimes(3);
	});
});
