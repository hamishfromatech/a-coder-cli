import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { localDaemon } from "@earendil-works/pi-env";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	continueDurableRun,
	type DurableRunResult,
	durableStoragePath,
	openDurableRun,
	resumeDurableRun,
	runDurablePrompt,
} from "../../src/core/durable/runner.ts";

const directories = new Set<string>();

afterEach(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
	directories.clear();
});

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-runner-"));
	directories.add(directory);
	return directory;
}

function setup() {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	return { faux, models };
}

describe("durable run runner", () => {
	it("runs a prompt to completion and returns the answer text", async () => {
		const storageDir = await tempDir();
		const cwd = await tempDir();
		const { faux, models } = setup();
		faux.setResponses([() => fauxAssistantMessage("done: checked the repo")]);

		const result = await runDurablePrompt({
			storageDir,
			runId: "cron-1",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			prompt: "check the repo",
			instructions: "You are the maintenance agent.",
		});

		expect(result.status).toBe("done");
		expect(result.text).toContain("checked the repo");
	});

	it("resumes an interrupted run from its storage", async () => {
		const storageDir = await tempDir();
		const cwd = await tempDir();
		const { faux, models } = setup();
		// The first response never answers: the run stays busy, then the storage is
		// reopened — the "process died mid-request" shape.
		faux.setResponses([
			(_context, options) =>
				new Promise((_resolve, reject) => {
					options!.signal?.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
				}),
			() => fauxAssistantMessage("resumed answer"),
		]);

		const pending = runDurablePrompt({
			storageDir,
			runId: "cron-2",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			prompt: "long job",
		});
		// Let the request reach the provider, then abandon the first process.
		await new Promise((resolve) => setTimeout(resolve, 20));
		void pending.catch(() => {});

		const resumed = await resumeDurableRun({
			storageDir,
			runId: "cron-2",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
		});
		expect(resumed?.status).toBe("done");
	});

	it("continues an existing durable run with a follow-up prompt", async () => {
		const storageDir = await tempDir();
		const cwd = await tempDir();
		const { faux, models } = setup();
		faux.setResponses([() => fauxAssistantMessage("first answer")]);
		const first = await runDurablePrompt({
			storageDir,
			runId: "cron-continue",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			prompt: "first prompt",
		});
		expect(first.text).toContain("first answer");

		let followUpContext = "";
		faux.setResponses([
			(context) => {
				followUpContext = JSON.stringify(context.messages);
				return fauxAssistantMessage("second answer");
			},
		]);
		const second = await continueDurableRun({
			storageDir,
			runId: "cron-continue",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			prompt: "follow up",
		});
		expect(second.status).toBe("done");
		expect(second.text).toContain("second answer");
		expect(followUpContext).toContain("first answer");
		expect(followUpContext).toContain("follow up");
	});

	it("runs tools through the local pi-env daemon when env is daemon", async () => {
		const daemonBinary = localDaemon();
		if (!existsSync(daemonBinary)) return;
		const storageDir = await tempDir();
		const cwd = await tempDir();
		const { faux, models } = setup();
		faux.setResponses([
			() =>
				fauxAssistantMessage([fauxToolCall("write", { path: "durable-daemon.txt", content: "via daemon" })], {
					stopReason: "toolUse",
				}),
			() => fauxAssistantMessage("Wrote through the daemon."),
		]);
		const result = await runDurablePrompt({
			storageDir,
			runId: "cron-daemon",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			prompt: "write the file",
			env: { kind: "daemon" },
		});
		expect(result.status).toBe("done");
		expect(readFileSync(join(cwd, "durable-daemon.txt"), "utf8")).toBe("via daemon");
	});

	it("parks side-effecting tool calls behind an approval gate until approved", async () => {
		const storageDir = await tempDir();
		const cwd = await tempDir();
		const { faux, models } = setup();
		faux.setResponses([
			() =>
				fauxAssistantMessage(fauxToolCall("write", { path: "durable-approved.txt", content: "approved" }), {
					stopReason: "toolUse",
				}),
			() => fauxAssistantMessage("Wrote it."),
		]);
		const requests: { readonly id: string; readonly toolName: string }[] = [];
		const handle = await openDurableRun({
			storageDir,
			runId: "cron-approval",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			approvals: { request: (request) => requests.push(request) },
		});
		const submission = await handle.submit("write the file");
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		expect(requests[0]?.toolName).toBe("write");
		expect(await handle.respondApproval(requests[0]!.id, true)).toBe(true);
		const result = await submission.wait();
		expect(result.status).toBe("done");
		expect(result.text).toContain("Wrote it.");
		expect(readFileSync(join(cwd, "durable-approved.txt"), "utf8")).toBe("approved");
		await handle.close();
	});

	it("aborts an in-flight submission through a durable run handle", async () => {
		const storageDir = await tempDir();
		const cwd = await tempDir();
		const { faux, models } = setup();
		faux.setResponses([
			(_context, options) =>
				new Promise((_resolve, reject) => {
					options!.signal?.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
				}),
			() => fauxAssistantMessage("after abort"),
		]);
		const handle = await openDurableRun({
			storageDir,
			runId: "cron-handle-abort",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
		});
		const submission = await handle.submit("long job");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(await handle.abort()).toBe(true);
		let result: DurableRunResult;
		try {
			result = await submission.wait();
		} catch {
			result = { status: "unanswered" };
		}
		expect(result.status).not.toBe("done");
		await handle.close();

		const next = await continueDurableRun({
			storageDir,
			runId: "cron-handle-abort",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			prompt: "next prompt",
		});
		expect(next.status).toBe("done");
		expect(next.text).toContain("after abort");
	});

	it("derives a filesystem-safe storage path per run", () => {
		expect(durableStoragePath("/tmp/runs", "job/1 a")).toBe("/tmp/runs/job_1_a");
	});
});
