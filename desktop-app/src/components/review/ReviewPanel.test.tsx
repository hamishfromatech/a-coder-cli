import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewPanel } from "../../../../packages/platform/plugins/review/ReviewPanel.tsx";
import { useSessionStore } from "../../stores/session-store";
import { useReviewStore } from "../../stores/review-store";
import { gitBranchDiff, gitDiff, gitStatus } from "../../lib/rpc";

vi.mock("../../lib/rpc", () => ({
	gitStatus: vi.fn(),
	gitDiff: vi.fn(),
	gitBranchDiff: vi.fn(),
	readTextFile: vi.fn(),
}));

const mockedGitStatus = vi.mocked(gitStatus);
const mockedGitDiff = vi.mocked(gitDiff);
const mockedGitBranchDiff = vi.mocked(gitBranchDiff);

const EDIT_DIFF = ["  1 const a = 1", "-2 const tabs = []", "+2 const tabs = loadTabs()", "+3 persist();"].join(
	"\n",
);

function seedTurn(): void {
	useSessionStore.setState({
		messages: [
			{ role: "user", content: "Persist tabs" },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "edit-1",
						name: "edit",
						arguments: { file_path: "src/stores/tabs-store.ts" },
					},
				],
			},
			{
				role: "toolResult",
				toolCallId: "edit-1",
				isError: false,
				details: { diff: EDIT_DIFF },
				content: [],
			},
		] as never,
	});
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(textarea, value);
	textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function press(button: Element | null): void {
	expect(button).not.toBeNull();
	(button as HTMLElement).click();
}

function findButton(root: HTMLElement, text: string): HTMLButtonElement | undefined {
	return Array.from(root.querySelectorAll("button")).find((button) =>
		button.textContent?.trim().includes(text),
	);
}

describe("ReviewPanel", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		useReviewStore.setState({ comments: [] });
		seedTurn();
		mockedGitStatus.mockResolvedValue({
			branch: { name: "feat/x", ahead: 0, behind: 0 },
			staged: [],
			unstaged: [{ path: "src/working.ts", status: "modified", staged: false }],
			untracked: [],
		});
		mockedGitDiff.mockResolvedValue("@@ -1 +1 @@\n-old\n+new");
		mockedGitBranchDiff.mockResolvedValue({
			base: "origin/main",
			diff: "diff --git a/src/branch.ts b/src/branch.ts\n--- a/src/branch.ts\n+++ b/src/branch.ts\n@@ -1 +1 @@\n-old\n+new",
		});
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.clearAllMocks();
	});

	it("renders the last turn's edits and attaches, resolves and reopens a line comment", async () => {
		act(() => root.render(<ReviewPanel projectPath="/repo" />));
		expect(container.textContent).toContain("last turn · 1 file");
		expect(container.textContent).toContain("tabs-store.ts");
		expect(container.textContent).toContain("persist();");

		// Comment on line 3 (the second added line).
		act(() => press(container.querySelector('button[aria-label="Comment on line 3"]')));
		const textarea = container.querySelector<HTMLTextAreaElement>(
			'textarea[placeholder="Leave a comment…"]',
		);
		expect(textarea).not.toBeNull();
		act(() => setTextareaValue(textarea!, "Rename this to persistTabs"));
		act(() => press(findButton(container, "Comment") ?? null));
		expect(container.textContent).toContain("Rename this to persistTabs");
		expect(useReviewStore.getState().comments).toHaveLength(1);
		expect(useReviewStore.getState().comments[0]).toMatchObject({
			path: "src/stores/tabs-store.ts",
			line: 3,
			resolved: false,
		});

		// Attaching dispatches the composer event with the comment payload.
		const events: Array<{ path: string; line: number; body: string }> = [];
		const listener = (event: Event) => {
			events.push((event as CustomEvent<{ path: string; line: number; body: string }>).detail);
		};
		window.addEventListener("a-coder:attach-review-comment", listener);
		act(() => press(findButton(container, "Attach to composer") ?? null));
		window.removeEventListener("a-coder:attach-review-comment", listener);
		expect(events).toEqual([
			{ path: "src/stores/tabs-store.ts", line: 3, body: "Rename this to persistTabs" },
		]);

		// Resolve hides the thread; the footer offers to show it again.
		act(() => press(findButton(container, "Resolve") ?? null));
		expect(container.textContent).not.toContain("Rename this to persistTabs");
		expect(container.textContent).toContain("Show 1 resolved");

		act(() => press(findButton(container, "Show 1 resolved") ?? null));
		expect(container.textContent).toContain("Rename this to persistTabs");
		expect(container.textContent).toContain("Reopen");

		act(() => press(findButton(container, "Reopen") ?? null));
		expect(useReviewStore.getState().comments[0]?.resolved).toBe(false);
		expect(container.textContent).toContain("· open");
	});

	it("switches to working and branch scopes", async () => {
		act(() => root.render(<ReviewPanel projectPath="/repo" />));

		await act(async () => {
			press(findButton(container, "Working") ?? null);
		});
		await act(async () => {
			await Promise.resolve();
		});
		expect(container.textContent).toContain("working tree · 1 file");
		expect(container.textContent).toContain("src/working.ts");

		await act(async () => {
			press(findButton(container, "Branch") ?? null);
		});
		await act(async () => {
			await Promise.resolve();
		});
		expect(container.textContent).toContain("vs origin/main");
		expect(container.textContent).toContain("src/branch.ts");
	});
});
