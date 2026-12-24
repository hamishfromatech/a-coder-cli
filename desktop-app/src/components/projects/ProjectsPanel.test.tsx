// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSummary } from "../../lib/rpc";

const rpc = vi.hoisted(() => ({
	projectList: vi.fn(),
	projectGet: vi.fn(),
	projectSubscribe: vi.fn(),
	projectUnsubscribe: vi.fn(),
	projectStart: vi.fn(),
	projectRun: vi.fn(),
	projectAnswer: vi.fn(),
	projectStop: vi.fn(),
	projectRemove: vi.fn(),
}));

vi.mock("../../lib/rpc", () => rpc);

import { ProjectsPanel } from "./ProjectsPanel";
import { useProjectsStore } from "../../stores/projects-store";

function project(id: string, patch: Partial<ProjectSummary> = {}): ProjectSummary {
	return {
		id,
		title: "Migrate billing module",
		goal: "Migrate the billing module",
		cwd: "/repo",
		provider: "faux",
		modelId: "faux-1",
		status: "waiting",
		createdAt: 1,
		updatedAt: Date.now(),
		budget: {},
		usage: { rounds: 2, inputTokens: 1200, outputTokens: 300, costUsd: 0 },
		pending: [],
		...patch,
	};
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

const flush = async () => {
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("ProjectsPanel", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		for (const fn of Object.values(rpc)) fn.mockReset();
		rpc.projectUnsubscribe.mockResolvedValue({});
		useProjectsStore.setState({
			projects: [],
			selectedId: null,
			detail: null,
			entries: [],
			loading: false,
			busyId: null,
			error: null,
			loadedAt: null,
		});
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("shows parked approvals in the inbox and answers them", async () => {
		const waiting = project("p1", {
			pending: [
				{
					kind: "approval",
					key: "k1",
					taskId: 1,
					createdAt: 1,
					tool: "bash",
					argsPreview: '{"command":"npm test"}',
					reason: "Runs the test suite",
				},
			],
		});
		rpc.projectList.mockResolvedValue({ projects: [waiting] });
		rpc.projectAnswer.mockResolvedValue({ resolved: true });

		await act(async () => {
			root.render(<ProjectsPanel />);
			await flush();
		});
		expect(container.textContent).toContain("Waiting for you · 1");
		expect(container.textContent).toContain("bash");
		const approve = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve");
		expect(approve).toBeTruthy();
		await act(async () => {
			approve!.click();
			await flush();
		});
		expect(rpc.projectAnswer).toHaveBeenCalledWith("p1", "k1", { allow: true });
	});

	it("starts a project in a chosen remote environment", async () => {
		rpc.projectList.mockResolvedValue({ projects: [] });
		const created = project("p3", { title: "Ship remote project", status: "idle" });
		rpc.projectStart.mockResolvedValue({
			project: created,
			fit: {
				recommendation: "long_running_project",
				confidence: 0.9,
				horizon: 0.5,
				parallelWork: 0.2,
				needsRemoteEnv: 0.8,
				checkpointFrequency: 0.2,
				budgetTier: "small",
				reasons: [],
				engine: "local",
			},
		});
		rpc.projectGet.mockResolvedValue({ project: created, entries: [] });
		rpc.projectSubscribe.mockResolvedValue({});

		await act(async () => {
			root.render(<ProjectsPanel />);
			await flush();
		});
		const newButton = container.querySelector<HTMLButtonElement>('button[aria-label="New project"]');
		expect(newButton).toBeTruthy();
		await act(async () => {
			newButton!.click();
			await flush();
		});
		const goalInput = container.querySelector<HTMLTextAreaElement>(
			'textarea[placeholder="What should the project accomplish?"]',
		);
		expect(goalInput).toBeTruthy();
		await act(async () => {
			setInputValue(goalInput!, "Ship remote project");
			await flush();
		});
		const envSelect = container.querySelector<HTMLSelectElement>("select");
		expect(envSelect).toBeTruthy();
		await act(async () => {
			envSelect!.value = "ssh";
			envSelect!.dispatchEvent(new Event("change", { bubbles: true }));
			await flush();
		});
		const hostInput = container.querySelector<HTMLInputElement>('input[placeholder="SSH host"]');
		expect(hostInput).toBeTruthy();
		await act(async () => {
			setInputValue(hostInput!, "devbox.example");
			await flush();
		});
		await act(async () => {
			hostInput!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			await flush();
		});
		expect(rpc.projectStart).toHaveBeenCalledWith(
			expect.objectContaining({ goal: "Ship remote project", env: "ssh", sshHost: "devbox.example", run: true }),
		);
	});

	it("answers a parked question and attaches to a project's transcript", async () => {
		const asking = project("p2", {
			pending: [{ kind: "question", key: "q1", taskId: 2, createdAt: 1, question: "Which port should it use?" }],
		});
		rpc.projectList.mockResolvedValue({ projects: [asking] });
		rpc.projectAnswer.mockResolvedValue({ resolved: true });
		rpc.projectGet.mockResolvedValue({
			project: asking,
			entries: [
				{ id: "1", role: "user", text: "Start the migration" },
				{ id: "2", role: "assistant", text: "Migrated the billing module." },
				{ id: "3", role: "tool", text: "ok", toolName: "write" },
			],
		});
		rpc.projectSubscribe.mockResolvedValue({});

		await act(async () => {
			root.render(<ProjectsPanel />);
			await flush();
		});
		const input = container.querySelector<HTMLInputElement>('input[placeholder="Answer…"]');
		expect(input).toBeTruthy();
		await act(async () => {
			setInputValue(input!, "8080");
			await flush();
		});
		await act(async () => {
			input!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			await flush();
		});
		expect(rpc.projectAnswer).toHaveBeenCalledWith("p2", "q1", expect.objectContaining({ text: "8080" }));

		const row = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Migrate billing module"));
		expect(row).toBeTruthy();
		await act(async () => {
			row!.click();
			await flush();
			await flush();
		});
		expect(rpc.projectGet).toHaveBeenCalledWith("p2", 200);
		expect(rpc.projectSubscribe).toHaveBeenCalledWith("p2");
		expect(container.textContent).toContain("Migrated the billing module.");
		expect(container.textContent).toContain("Transcript");
	});
});
