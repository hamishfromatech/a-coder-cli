// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSummary, ProjectTranscriptEntry } from "../lib/rpc";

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

vi.mock("../lib/rpc", () => rpc);

import { useProjectsStore } from "./projects-store";

function project(id: string, patch: Partial<ProjectSummary> = {}): ProjectSummary {
	return {
		id,
		title: `Project ${id}`,
		goal: "goal",
		cwd: "/repo",
		provider: "faux",
		modelId: "faux-1",
		status: "idle",
		createdAt: 1,
		updatedAt: 1,
		budget: {},
		usage: { rounds: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
		pending: [],
		...patch,
	};
}

const entry: ProjectTranscriptEntry = { id: "1", role: "user", text: "hello" };

function reset() {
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
	for (const fn of Object.values(rpc)) fn.mockReset();
	rpc.projectUnsubscribe.mockResolvedValue({});
}

beforeEach(reset);

describe("projects store", () => {
	it("loads the project list and tracks the attached project's detail and transcript", async () => {
		rpc.projectList.mockResolvedValue({ projects: [project("a")] });
		await useProjectsStore.getState().refresh();
		expect(useProjectsStore.getState().projects.map((p) => p.id)).toEqual(["a"]);
		expect(useProjectsStore.getState().error).toBeNull();

		rpc.projectGet.mockResolvedValue({ project: project("a"), entries: [entry] });
		rpc.projectSubscribe.mockResolvedValue({});
		await useProjectsStore.getState().select("a");
		expect(rpc.projectGet).toHaveBeenCalledWith("a", 200);
		expect(rpc.projectSubscribe).toHaveBeenCalledWith("a");
		expect(useProjectsStore.getState().selectedId).toBe("a");
		expect(useProjectsStore.getState().entries).toEqual([entry]);

		// A push snapshot updates the attached detail.
		useProjectsStore.getState().applyProjects([project("a", { status: "waiting" })]);
		expect(useProjectsStore.getState().detail?.status).toBe("waiting");

		// Activity for another project is ignored; for the attached one it applies.
		useProjectsStore.getState().applyActivity("b", []);
		expect(useProjectsStore.getState().entries).toEqual([entry]);
		const fresh = [{ id: "2", role: "assistant", text: "done" } satisfies ProjectTranscriptEntry];
		useProjectsStore.getState().applyActivity("a", fresh);
		expect(useProjectsStore.getState().entries).toEqual(fresh);

		// Removing the attached project from the snapshot clears the detail.
		useProjectsStore.getState().applyProjects([]);
		expect(useProjectsStore.getState().detail).toBeNull();
		expect(useProjectsStore.getState().entries).toEqual([]);

		await useProjectsStore.getState().select("a").catch(() => {});
		await useProjectsStore.getState().select(null);
		expect(rpc.projectUnsubscribe).toHaveBeenCalledWith("a");
		expect(useProjectsStore.getState().selectedId).toBeNull();
	});

	it("starts, answers, runs, and removes projects through the engine", async () => {
		const created = project("new", { title: "New project" });
		rpc.projectStart.mockResolvedValue({
			project: created,
			fit: {
				recommendation: "long_running_project",
				confidence: 0.9,
				horizon: 0.5,
				parallelWork: 0.2,
				needsRemoteEnv: 0.1,
				checkpointFrequency: 0.3,
				budgetTier: "small",
				reasons: [],
				engine: "local",
			},
		});
		rpc.projectList.mockResolvedValue({ projects: [created] });
		rpc.projectGet.mockResolvedValue({ project: created, entries: [] });
		rpc.projectSubscribe.mockResolvedValue({});

		const id = await useProjectsStore
			.getState()
			.start({ goal: "ship it", run: true, provider: "faux", modelId: "faux-1" });
		expect(id).toBe("new");
		expect(rpc.projectStart).toHaveBeenCalledWith({
			goal: "ship it",
			run: true,
			provider: "faux",
			modelId: "faux-1",
		});
		expect(useProjectsStore.getState().selectedId).toBe("new");

		rpc.projectAnswer.mockResolvedValue({ resolved: true });
		await useProjectsStore.getState().answer("new", "k1", { allow: true });
		expect(rpc.projectAnswer).toHaveBeenCalledWith("new", "k1", { allow: true });

		rpc.projectRun.mockImplementation(async () => {
			expect(useProjectsStore.getState().busyId).toBe("new");
			return { status: "waiting", rounds: 1, finished: false, usage: created.usage, pending: [] };
		});
		await useProjectsStore.getState().run("new", "continue", 2);
		expect(rpc.projectRun).toHaveBeenCalledWith("new", "continue", 2);
		expect(useProjectsStore.getState().busyId).toBeNull();

		rpc.projectRemove.mockResolvedValue({ removed: true });
		await useProjectsStore.getState().remove("new");
		expect(useProjectsStore.getState().selectedId).toBeNull();
	});

	it("records engine errors on refresh, start, and actions", async () => {
		rpc.projectList.mockRejectedValue(new Error("engine down"));
		await useProjectsStore.getState().refresh();
		expect(useProjectsStore.getState().error).toBe("engine down");

		rpc.projectStart.mockRejectedValue(new Error("no model"));
		expect(await useProjectsStore.getState().start({ goal: "x" })).toBeNull();
		expect(useProjectsStore.getState().error).toBe("no model");

		rpc.projectList.mockResolvedValue({ projects: [] });
		rpc.projectRun.mockRejectedValue(new Error("run failed"));
		await useProjectsStore.getState().run("x");
		expect(useProjectsStore.getState().error).toBe("run failed");
		expect(useProjectsStore.getState().busyId).toBeNull();
	});
});
