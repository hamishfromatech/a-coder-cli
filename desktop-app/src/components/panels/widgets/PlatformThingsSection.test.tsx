import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformThingKindsMock = vi.fn();
const platformWorkspaceThingsMock = vi.fn();
const platformCreateThingMock = vi.fn();
const platformUpdateThingMock = vi.fn();
const platformDeleteThingMock = vi.fn();
const platformMoveThingMock = vi.fn();
const platformThingRecordsMock = vi.fn();
const platformAddRecordMock = vi.fn();

vi.mock("../../../lib/platform-server", () => ({
	platformThingKinds: (...args: unknown[]) => platformThingKindsMock(...args),
	platformWorkspaceThings: (...args: unknown[]) => platformWorkspaceThingsMock(...args),
	platformCreateThing: (...args: unknown[]) => platformCreateThingMock(...args),
	platformUpdateThing: (...args: unknown[]) => platformUpdateThingMock(...args),
	platformDeleteThing: (...args: unknown[]) => platformDeleteThingMock(...args),
	platformMoveThing: (...args: unknown[]) => platformMoveThingMock(...args),
	platformThingRecords: (...args: unknown[]) => platformThingRecordsMock(...args),
	platformAddRecord: (...args: unknown[]) => platformAddRecordMock(...args),
}));

import type { PlatformWorkspace } from "../../../lib/platform-server";
import { PlatformThingsSection, thingSummary } from "./PlatformThingsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORKSPACES: readonly PlatformWorkspace[] = [
	{
		id: "w1",
		kind: "acoder.coding.project",
		name: "Demo project",
		parent: "",
		path: "/w1",
		private: false,
		createdAt: 1,
	},
	{
		id: "w2",
		kind: "acoder.office.project",
		name: "Office",
		parent: "",
		path: "/w2",
		private: false,
		createdAt: 1,
	},
];

const KINDS = [
	{ name: "acoder.cron.job", title: "Cron job", workspace: false, leaf: false, agent: false, ticks: [] },
	{ name: "acoder.office.coworker", title: "Coworker", workspace: false, leaf: false, agent: false, ticks: [] },
	{ name: "acoder.office.huddle", title: "Huddle", workspace: false, leaf: false, agent: false, ticks: [] },
];

function thing(
	id: string,
	workspace: string,
	kind: string,
	name: string,
	data: Record<string, unknown>,
): {
	id: string;
	workspace: string;
	kind: string;
	name: string;
	data: string;
	createdBy: string;
	createdAt: number;
} {
	return { id, workspace, kind, name, data: JSON.stringify(data), createdBy: "owner", createdAt: 1767225600000 };
}

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("thingSummary", () => {
	it("summarizes a cron job schedule, state and first prompt line", () => {
		const summary = thingSummary(
			JSON.stringify({
				schedule: { kind: "daily", time: "09:00" },
				enabled: true,
				nextRunAt: 1767225600000,
				prompt: "Triage CI failures\nThen report",
			}),
		);
		expect(summary).toContain("daily at 09:00");
		expect(summary).toContain("enabled");
		expect(summary).toContain("next ");
		expect(summary).toContain("Triage CI failures");
		expect(summary).not.toContain("Then report");
	});

	it("summarizes coworkers, huddles and errands", () => {
		expect(
			thingSummary(
				JSON.stringify({ handle: "atlas", title: "Scout", autonomy: "supervised", model: "provider/model" }),
			),
		).toBe("@atlas · Scout · supervised · provider/model");
		expect(thingSummary(JSON.stringify({ members: ["atlas", "echo"], pinned: true }))).toBe("2 members · pinned");
		expect(
			thingSummary(
				JSON.stringify({
					schedule: { kind: "every", minutes: 30 },
					enabled: false,
					delivery: "dm",
					prompt: "Check the inbox",
				}),
			),
		).toBe("every 30 min · paused · to dm · Check the inbox");
	});

	it("falls back to scalar fields and tolerates malformed data", () => {
		expect(thingSummary(JSON.stringify({ command: "npx server", args: ["--port", "1"] }))).toBe(
			"command: npx server",
		);
		expect(thingSummary("not json")).toBe("");
		expect(thingSummary("[1,2,3]")).toBe("");
	});
});

describe("PlatformThingsSection", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		platformThingKindsMock.mockReset();
		platformWorkspaceThingsMock.mockReset();
		platformCreateThingMock.mockReset();
		platformUpdateThingMock.mockReset();
		platformDeleteThingMock.mockReset();
		platformMoveThingMock.mockReset();
		platformThingRecordsMock.mockReset();
		platformAddRecordMock.mockReset();
		platformCreateThingMock.mockResolvedValue({ id: "t4" });
		platformUpdateThingMock.mockResolvedValue(undefined);
		platformDeleteThingMock.mockResolvedValue(undefined);
		platformMoveThingMock.mockResolvedValue(undefined);
		platformThingRecordsMock.mockResolvedValue([]);
		platformAddRecordMock.mockResolvedValue({ id: "r1" });
		platformThingKindsMock.mockResolvedValue(KINDS);
		platformWorkspaceThingsMock.mockImplementation(async (workspaceId: string) => {
			if (workspaceId === "w1") {
				return [
					thing("t1", "w1", "acoder.cron.job", "Morning triage", {
						schedule: { kind: "daily", time: "09:00" },
						enabled: true,
						prompt: "Triage CI failures",
					}),
				];
			}
			return [
				thing("t2", "w2", "acoder.office.coworker", "Atlas", { handle: "atlas", title: "Scout" }),
				thing("t3", "w2", "acoder.office.huddle", "Standup", { members: ["atlas"] }),
			];
		});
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

	it("lists imported cron and office things grouped by kind", async () => {
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		expect(platformWorkspaceThingsMock).toHaveBeenCalledWith("w1");
		expect(platformWorkspaceThingsMock).toHaveBeenCalledWith("w2");
		expect(container.textContent).toContain("Things");
		expect(container.textContent).toContain("3");
		expect(container.textContent).toContain("Cron job");
		expect(container.textContent).toContain("Morning triage");
		expect(container.textContent).toContain("daily at 09:00");
		expect(container.textContent).toContain("Demo project");
		expect(container.textContent).toContain("Coworker");
		expect(container.textContent).toContain("@atlas · Scout");
		expect(container.textContent).toContain("Huddle");
		expect(container.textContent).toContain("1 member");
		expect(container.textContent).toContain("Office");
	});

	it("filters things by kind", async () => {
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		const select = container.querySelector<HTMLSelectElement>('select[aria-label="Filter things by kind"]');
		expect(select).not.toBeNull();
		act(() => {
			select!.value = "acoder.office.coworker";
			select!.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(container.textContent).toContain("Atlas");
		expect(container.textContent).not.toContain("Morning triage");
		expect(container.textContent).not.toContain("Standup");
	});

	it("shows the empty state when there are no things", async () => {
		platformWorkspaceThingsMock.mockResolvedValue([]);
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		expect(container.textContent).toContain("Nothing here yet");
	});

	it("creates a thing through the New form", async () => {
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		const newButton = buttonByText("New");
		expect(newButton).not.toBeUndefined();
		await act(async () => {
			newButton!.click();
		});
		const nameInput = container.querySelector<HTMLInputElement>('input[aria-label="Name for the new thing"]');
		expect(nameInput).not.toBeNull();
		act(() => setInputValue(nameInput!, "Nightly backup"));
		const createButton = buttonByText("Create");
		expect(createButton).not.toBeUndefined();
		await act(async () => {
			createButton!.click();
		});
		expect(platformCreateThingMock).toHaveBeenCalledWith("w1", {
			kind: "acoder.cron.job",
			name: "Nightly backup",
		});
		expect(platformWorkspaceThingsMock).toHaveBeenCalledWith("w1");
		expect(platformWorkspaceThingsMock).toHaveBeenCalledTimes(4);
	});

	it("renames a thing inline", async () => {
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		const renameButton = container.querySelector<HTMLButtonElement>('button[aria-label="Rename Morning triage"]');
		expect(renameButton).not.toBeUndefined();
		await act(async () => {
			renameButton!.click();
		});
		const nameInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="New name for Morning triage"]',
		);
		expect(nameInput).not.toBeNull();
		act(() => setInputValue(nameInput!, "Evening triage"));
		const saveButton = buttonByText("Save");
		expect(saveButton).not.toBeUndefined();
		await act(async () => {
			saveButton!.click();
		});
		expect(platformUpdateThingMock).toHaveBeenCalledWith("t1", { name: "Evening triage" });
	});

	it("moves a thing to another workspace", async () => {
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		const moveButton = container.querySelector<HTMLButtonElement>('button[aria-label="Move Morning triage"]');
		expect(moveButton).not.toBeUndefined();
		await act(async () => {
			moveButton!.click();
		});
		const select = container.querySelector<HTMLSelectElement>(
			'select[aria-label="Move Morning triage to workspace"]',
		);
		expect(select).not.toBeNull();
		expect(select!.value).toBe("w2");
		const applyButton = buttonByText("Move");
		expect(applyButton).not.toBeUndefined();
		await act(async () => {
			applyButton!.click();
		});
		expect(platformMoveThingMock).toHaveBeenCalledWith("t1", "w2");
	});

	it("deletes a thing after confirmation", async () => {
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		const deleteButton = container.querySelector<HTMLButtonElement>('button[aria-label="Delete Atlas"]');
		expect(deleteButton).not.toBeUndefined();
		await act(async () => {
			deleteButton!.click();
		});
		expect(container.textContent).toContain("Delete “Atlas”?");
		const confirmButton = buttonByText("Delete");
		expect(confirmButton).not.toBeUndefined();
		await act(async () => {
			confirmButton!.click();
		});
		expect(platformDeleteThingMock).toHaveBeenCalledWith("t2");
	});

	it("shows records for a thing and adds one", async () => {
		platformThingRecordsMock.mockResolvedValue([
			{ id: "r1", at: "t1", party: "owner", action: "created", detail: "", createdAt: 1767225600000 },
		]);
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		const recordsButton = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Show records for Morning triage"]',
		);
		expect(recordsButton).not.toBeUndefined();
		await act(async () => {
			recordsButton!.click();
		});
		expect(platformThingRecordsMock).toHaveBeenCalledWith("t1");
		expect(container.textContent).toContain("created");
		expect(container.textContent).toContain("owner");
		const actionInput = container.querySelector<HTMLInputElement>(
			'input[aria-label="Record action for Morning triage"]',
		);
		expect(actionInput).not.toBeNull();
		act(() => setInputValue(actionInput!, "reviewed"));
		const addButton = buttonByText("Add");
		expect(addButton).not.toBeUndefined();
		await act(async () => {
			addButton!.click();
		});
		expect(platformAddRecordMock).toHaveBeenCalledWith("t1", { action: "reviewed" });
	});

	it("surfaces a workspace things failure while still listing the others", async () => {
		platformWorkspaceThingsMock.mockImplementation(async (workspaceId: string) => {
			if (workspaceId === "w1") throw new Error("permission denied");
			return [thing("t2", "w2", "acoder.office.coworker", "Atlas", { handle: "atlas" })];
		});
		await act(async () => {
			root.render(<PlatformThingsSection workspaces={WORKSPACES} />);
		});
		expect(container.textContent).toContain("permission denied");
		expect(container.textContent).toContain("Atlas");
	});
});
