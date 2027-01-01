import { describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import { createWatchChecksToolDefinition, type WatchChecksOptions } from "../src/core/tools/watch-checks.ts";

interface GhCall {
	readonly args: readonly string[];
}

/** A fake `gh`: each `pr checks` look returns the next snapshot; `pr view` answers with a pull request number. */
function fakeGh(
	snapshots: readonly (readonly { name: string; bucket: string; link?: string }[])[],
	options: { views?: { number: number } | "error"; stderr?: string } = {},
): {
	run: NonNullable<WatchChecksOptions["run"]>;
	calls: GhCall[];
} {
	const calls: GhCall[] = [];
	let look = 0;
	const run: NonNullable<WatchChecksOptions["run"]> = async (args) => {
		calls.push({ args });
		if (args[0] === "pr" && args[1] === "view") {
			if (options.views === "error")
				return { code: 1, stdout: "", stderr: options.stderr ?? "no pull requests found for branch 'feat'" };
			return { code: 0, stdout: JSON.stringify(options.views ?? { number: 12 }), stderr: "" };
		}
		const snapshot = snapshots[Math.min(look, snapshots.length - 1)] ?? [];
		look += 1;
		return {
			code: snapshot.some((check) => check.bucket === "pending") ? 8 : 0,
			stdout: JSON.stringify(snapshot),
			stderr: "",
		};
	};
	return { run, calls };
}

const noSleep = async (): Promise<void> => {};

/** The tool only reads `cwd` from its context; the rest of a session context is not its business. */
const context = { cwd: "/repo" } as unknown as ExtensionToolContext;

function text(result: { content: readonly { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("\n");
}

describe("watch_checks", () => {
	it("waits until every check has finished and reports the failures", async () => {
		const { run, calls } = fakeGh([
			[
				{ name: "build", bucket: "pass" },
				{ name: "test", bucket: "pending", link: "https://github.com/o/r/actions/runs/1" },
			],
			[
				{ name: "build", bucket: "pass" },
				{ name: "test", bucket: "fail", link: "https://github.com/o/r/actions/runs/1" },
				{ name: "lint", bucket: "skipping" },
			],
		]);
		const definition = createWatchChecksToolDefinition({ run, sleep: noSleep });
		const result = await definition.execute("call-1", { pullRequest: "42" }, undefined, undefined, context);

		expect(calls.filter((call) => call.args[1] === "checks")).toHaveLength(2);
		expect(text(result)).toContain("1 passed, 1 failed, 1 skipped");
		expect(text(result)).toContain("- test — https://github.com/o/r/actions/runs/1");
		expect(text(result)).not.toContain("Still going");
		expect(result.details?.timedOut).toBeUndefined();
	});

	it("waits for the checkout's own pull request when none is named", async () => {
		const { run, calls } = fakeGh([[{ name: "build", bucket: "pass" }]], { views: { number: 12 } });
		const definition = createWatchChecksToolDefinition({ run, sleep: noSleep });
		const result = await definition.execute("call-2", {}, undefined, undefined, context);

		expect(calls[0]?.args).toContain("view");
		const checks = calls.find((call) => call.args[1] === "checks");
		expect(checks?.args).toContain("12");
		expect(result.details?.pullRequest).toBe(12);
		expect(text(result)).toContain("Checks for #12: 1 passed.");
	});

	it("says so when it runs out of its wait, listing what is still going", async () => {
		const { run } = fakeGh([
			[
				{ name: "build", bucket: "pending" },
				{ name: "test", bucket: "pass" },
			],
		]);
		const definition = createWatchChecksToolDefinition({ run });
		const result = await definition.execute(
			"call-3",
			{ pullRequest: "7", timeoutMs: 1000 },
			undefined,
			undefined,
			context,
		);

		expect(text(result)).toContain("Ran out of its");
		expect(text(result)).toContain("Still going after");
		expect(text(result)).toContain("- build");
		expect(result.details?.timedOut).toBe(true);
	});

	it("reports a checkout with no pull request to wait for", async () => {
		const { run } = fakeGh([], { views: "error" });
		const definition = createWatchChecksToolDefinition({ run, sleep: noSleep });
		await expect(definition.execute("call-4", {}, undefined, undefined, context)).rejects.toThrow(
			/No pull request to wait for here.*no pull requests found for branch 'feat'/,
		);
	});

	it("passes an explicit repository and target through to gh", async () => {
		const { run, calls } = fakeGh([[{ name: "build", bucket: "pass" }]]);
		const definition = createWatchChecksToolDefinition({ run, sleep: noSleep });
		await definition.execute(
			"call-5",
			{ pullRequest: "https://github.com/o/r/pull/9", repo: "o/r" },
			undefined,
			undefined,
			context,
		);

		const checks = calls.find((call) => call.args[1] === "checks");
		expect(checks?.args).toEqual(
			expect.arrayContaining([
				"pr",
				"checks",
				"https://github.com/o/r/pull/9",
				"--json",
				"name,bucket,link",
				"--repo",
				"o/r",
			]),
		);
		// A URL target is used as it is: no `pr view` round trip to resolve a branch.
		expect(calls.some((call) => call.args[1] === "view")).toBe(false);
	});
});
