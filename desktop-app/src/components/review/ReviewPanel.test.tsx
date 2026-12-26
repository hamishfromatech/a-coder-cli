import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("@earendil-works/a-coder-platform/v1/web", () => ({
	platformRequest: h.request,
}));

import { useReviewStore } from "../../../../packages/platform/plugins/review/comments.ts";
import { ReviewPanel } from "../../../../packages/platform/plugins/review/ReviewPanel.tsx";

const EDIT_DIFF = ["  1 const a = 1", "-2 const tabs = []", "+2 const tabs = loadTabs()", "+3 persist();"].join(
	"\n",
);

const TURN_FILES = [
	{
		path: "src/stores/tabs-store.ts",
		added: 2,
		removed: 1,
		source: "turn",
		lines: [
			{ kind: "ctx", text: "const a = 1", oldNo: 1, newNo: 1 },
			{ kind: "del", text: "const tabs = []", oldNo: 2 },
			{ kind: "add", text: "const tabs = loadTabs()", newNo: 2 },
			{ kind: "add", text: "persist();", newNo: 3 },
		],
	},
];

function mockPlatform(): void {
	h.request.mockImplementation(async (method: string, path: string, body?: unknown) => {
		if (path.startsWith("/api/review/turn")) return { status: 200, body: { files: TURN_FILES } };
		if (path.startsWith("/api/review/git/status")) {
			return {
				status: 200,
				body: {
					status: {
						branch: { name: "feat/x", ahead: 0, behind: 0 },
						staged: [],
						unstaged: [{ path: "src/working.ts", status: "modified", staged: false }],
						untracked: [],
					},
				},
			};
		}
		if (path.startsWith("/api/review/git/diff")) {
			return { status: 200, body: { diff: "@@ -1 +1 @@\n-old\n+new" } };
		}
		if (path.startsWith("/api/review/git/branch-diff")) {
			return {
				status: 200,
				body: {
					base: "origin/main",
					diff: "diff --git a/src/branch.ts b/src/branch.ts\n--- a/src/branch.ts\n+++ b/src/branch.ts\n@@ -1 +1 @@\n-old\n+new",
				},
			};
		}
		if (path === "/api/review/comments" && method === "GET") {
			return { status: 200, body: { comments: [] } };
		}
		if (path === "/api/review/comments" && method === "POST") {
			return { status: 200, body: { comment: body } };
		}
		if (path.startsWith("/api/review/comments/")) {
			return { status: 200, body: { ok: true } };
		}
		return { status: 404, body: { error: "not found" } };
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

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("ReviewPanel", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		useReviewStore.setState({ comments: [] });
		mockPlatform();
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.clearAllMocks();
	});

	it("renders the last turn's edits and attaches, resolves and reopens a line comment", async () => {
		act(() => root.render(<ReviewPanel projectPath="/repo" />));
		await settle();
		expect(EDIT_DIFF).toContain("persist");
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
		await settle();

		await act(async () => {
			press(findButton(container, "Working") ?? null);
		});
		await settle();
		expect(container.textContent).toContain("working tree · 1 file");
		expect(container.textContent).toContain("src/working.ts");

		await act(async () => {
			press(findButton(container, "Branch") ?? null);
		});
		await settle();
		expect(container.textContent).toContain("vs origin/main");
		expect(container.textContent).toContain("src/branch.ts");
	});
});
