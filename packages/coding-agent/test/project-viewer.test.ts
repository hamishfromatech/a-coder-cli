import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectService } from "../src/core/project/service.ts";
import type { ProjectSummary, ProjectTranscriptEntry } from "../src/core/project/summary.ts";
import { ProjectsViewerComponent } from "../src/modes/interactive/components/projects-viewer.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

initTheme("dark");

const viewers: ProjectsViewerComponent[] = [];

afterEach(() => {
	while (viewers.length > 0) viewers.pop()?.dispose();
});

function summary(id: string, patch: Partial<ProjectSummary> = {}): ProjectSummary {
	return {
		id,
		title: "Build the dental clinic CRM",
		goal: "Build a small dental clinic CRM",
		cwd: "/tmp/dental",
		provider: "faux",
		modelId: "faux-1",
		status: "waiting",
		createdAt: 1,
		updatedAt: Date.now(),
		budget: {},
		usage: { rounds: 1, inputTokens: 1200, outputTokens: 300, costUsd: 0 },
		plan: {
			total: 2,
			done: 1,
			next: "Dashboard & verification",
			items: [
				{ index: 0, text: "Scaffold & data layer", done: true },
				{ index: 1, text: "Dashboard & verification", done: false },
			],
		},
		pending: [],
		...patch,
	};
}

const ENTRIES: ProjectTranscriptEntry[] = [
	{ id: "1", role: "user", text: "Build a small dental clinic CRM" },
	{ id: "2", role: "tool", text: "wrote server.js", toolName: "write" },
	{ id: "3", role: "assistant", text: "Scaffolding the server and SQLite layer." },
];

const flush = async () => {
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
};

function createViewer(initial: ProjectSummary[], patchActions = {}) {
	let projects = initial;
	const transcript = ENTRIES;
	const getTranscript = vi.fn(async () => transcript);
	const service = {
		summaries: () => projects,
		getTranscript,
	} as unknown as ProjectService;
	const actions = {
		run: vi.fn(),
		answer: vi.fn(async () => true),
		stop: vi.fn(async () => true),
		remove: vi.fn(async () => true),
		create: vi.fn(async (goal: string) => {
			const created = summary("new-1", { title: goal, status: "running", pending: [], updatedAt: Date.now() });
			projects = [...projects, created];
			return { id: created.id };
		}),
		...patchActions,
	};
	const setProjects = (next: ProjectSummary[]) => {
		projects = next;
	};
	const viewer = new ProjectsViewerComponent({
		service,
		cwd: "/tmp/dental",
		tui: { requestRender: () => {}, terminal: { rows: 32 } },
		onClose: () => {},
		actions,
	});
	viewers.push(viewer);
	return { viewer, actions, setProjects, getTranscript };
}

function render(viewer: ProjectsViewerComponent, width = 110): string {
	return stripAnsi(viewer.render(width).join("\n"));
}

describe("ProjectsViewerComponent", () => {
	it("lists projects with live progress and opens a detail view with plan, pending approvals and transcript", async () => {
		const approval = {
			kind: "approval" as const,
			key: "k1",
			taskId: 7,
			createdAt: 1,
			tool: "bash",
			argsPreview: '{"command":"npm test"}',
			reason: "Run the test suite",
		};
		const waiting = summary("p1", { pending: [approval] });
		const { viewer, actions, setProjects, getTranscript } = createViewer([waiting]);
		await flush();

		let output = render(viewer);
		expect(output).toContain("Durable projects");
		expect(output).toContain("Build the dental clinic CRM");
		expect(output).toContain("waiting for you");
		expect(output).toContain("1 waiting for you");
		expect(output).toContain("1/2");

		// Enter opens the attached detail view and fetches the durable transcript.
		viewer.handleInput("\r");
		await flush();
		await flush();
		expect(getTranscript).toHaveBeenCalledWith("p1", 120);
		output = render(viewer);
		expect(output).toContain("Build a small dental clinic CRM");
		expect(output).toContain("Plan");
		expect(output).toContain("Scaffold & data layer");
		expect(output).toContain("Dashboard & verification");
		expect(output).toContain("Approval needed");
		expect(output).toContain("npm test");
		expect(output).toContain("Transcript");
		expect(output).toContain("Scaffolding the server and SQLite layer.");

		// 'a' approves the parked request.
		actions.answer.mockImplementation(async () => {
			setProjects([{ ...waiting, pending: [] }]);
			return true;
		});
		viewer.handleInput("a");
		await flush();
		await flush();
		expect(actions.answer).toHaveBeenCalledWith("p1", "k1", { allow: true });
		output = render(viewer);
		expect(output).toContain("Approved bash");
		expect(output).not.toContain("Approval needed");
	});

	it("starts a new project from a goal and follows it", async () => {
		const { viewer, actions } = createViewer([]);
		await flush();
		expect(render(viewer)).toContain("No durable projects yet");

		viewer.handleInput("n");
		expect(render(viewer)).toContain("New project goal");
		viewer.handleInput("Build a booking site");
		viewer.handleInput("\r");
		await flush();
		await flush();
		expect(actions.create).toHaveBeenCalledWith("Build a booking site");
		expect(render(viewer)).toContain("Project started");
	});

	it("answers a parked question from the detail view", async () => {
		const question = {
			kind: "question" as const,
			key: "q1",
			taskId: 9,
			createdAt: 1,
			question: "Which port should the server use?",
		};
		const { viewer, actions, setProjects } = createViewer([
			summary("p2", { status: "waiting", pending: [question] }),
		]);
		await flush();
		viewer.handleInput("\r");
		await flush();
		await flush();
		expect(render(viewer)).toContain("Which port should the server use?");

		viewer.handleInput("q");
		expect(render(viewer)).toContain("> Answer:");
		viewer.handleInput("8080");
		actions.answer.mockImplementation(async () => {
			setProjects([summary("p2", { status: "running", pending: [] })]);
			return true;
		});
		viewer.handleInput("\r");
		await flush();
		await flush();
		expect(actions.answer).toHaveBeenCalledWith("p2", "q1", { text: "8080" });
		expect(render(viewer)).toContain("Answer sent.");
	});
});
