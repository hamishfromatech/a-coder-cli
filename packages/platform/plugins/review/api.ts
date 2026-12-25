// Platform routes for the Review plugin's git, text and latest-turn data.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type { GitStatus, ReviewFile } from "./review.ts";

async function reviewJson<T>(path: string): Promise<T> {
	const response = await platformRequest<T>("GET", path);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		const reason =
			raw !== null && typeof raw === "object" && !Array.isArray(raw)
				? ((raw as { readonly message?: unknown; readonly error?: unknown }).message ??
					(raw as { readonly error?: unknown }).error)
				: undefined;
		throw new Error(typeof reason === "string" && reason !== "" ? reason : `Review request failed (${response.status})`);
	}
	return response.body;
}

export async function reviewGitStatus(cwd: string): Promise<GitStatus> {
	return (await reviewJson<{ readonly status: GitStatus }>(`/api/review/git/status?cwd=${encodeURIComponent(cwd)}`)).status;
}

export async function reviewGitDiff(cwd: string, path: string, staged?: boolean): Promise<string> {
	const params = new URLSearchParams({ cwd, path });
	if (staged === true) params.set("staged", "1");
	return (await reviewJson<{ readonly diff: string }>(`/api/review/git/diff?${params.toString()}`)).diff;
}

export async function reviewGitBranchDiff(cwd: string): Promise<{ readonly base: string | null; readonly diff: string }> {
	return await reviewJson<{ readonly base: string | null; readonly diff: string }>(
		`/api/review/git/branch-diff?cwd=${encodeURIComponent(cwd)}`,
	);
}

export async function reviewTurnFiles(cwd: string): Promise<ReviewFile[]> {
	return (await reviewJson<{ readonly files: ReviewFile[] }>(`/api/review/turn?cwd=${encodeURIComponent(cwd)}`)).files;
}

export async function reviewReadTextFile(path: string): Promise<string> {
	return (await reviewJson<{ readonly content: string }>(`/api/review/read-text?path=${encodeURIComponent(path)}`))
		.content;
}
