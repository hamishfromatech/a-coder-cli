import { compare, valid } from "semver";
import { INSTALLER_REPO } from "../config.ts";
import { authHeaders } from "./github-auth.ts";
import { getPiUserAgent } from "./pi-user-agent.ts";

// This fork publishes releases via GitHub, so the latest-version check
// queries the repo's releases/latest API (tag_name) rather than the
// upstream a-coder-cli.dev endpoint. Override with A_CODER_LATEST_VERSION_URL.
// The repository was renamed from `pi-mono` to `a-coder-cli`; name it directly
// so every check does not spend a 301 redirect first.
/** Default latest-release endpoint used when A_CODER_LATEST_VERSION_URL is unset. Exported so
 *  tests can pin their mocks to the same URL and fail loudly on drift instead of hitting
 *  "Unexpected fetch" mid-suite. */
export const DEFAULT_LATEST_RELEASE_API_URL =
	"https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest";

const LATEST_VERSION_URL = process.env.A_CODER_LATEST_VERSION_URL ?? DEFAULT_LATEST_RELEASE_API_URL;
const DEFAULT_VERSION_CHECK_TIMEOUT_MS = 10000;
// A release tag is the only thing that names a version. Desktop-only tags such
// as "desktop-v0.80.217" can hold GitHub's "Latest" and must not be reported
// as an update (or as a junk version string).
const RELEASE_TAG_PATTERN = /^v?\d+\.\d+\.\d+$/;

export interface LatestPiRelease {
	version: string;
	packageName?: string;
	note?: string;
}

/**
 * Outcome of a latest-release lookup. Every failure keeps the reason instead
 * of collapsing to `undefined`, so the update command can say what went wrong
 * (rate limit, missing release, desktop-only tag, network) and what to do.
 */
export type LatestPiReleaseResult =
	| { status: "ok"; release: LatestPiRelease }
	| { status: "disabled"; source: "A_CODER_CLI_OFFLINE" | "A_CODER_CLI_SKIP_VERSION_CHECK" }
	| { status: "rate-limited"; httpStatus: number; url: string; authenticated: boolean; resetAt?: string }
	| { status: "not-found"; httpStatus: number; url: string }
	| { status: "non-version-tag"; tag: string; url: string }
	| { status: "http-error"; httpStatus: number; url: string }
	| { status: "invalid-response"; url: string }
	| { status: "network-error"; url: string; message: string };

export type LatestPiReleaseFailure = Exclude<LatestPiReleaseResult, { status: "ok" }>;

export function comparePackageVersions(leftVersion: string, rightVersion: string): number | undefined {
	const left = valid(leftVersion.trim());
	const right = valid(rightVersion.trim());
	if (!left || !right) {
		return undefined;
	}
	return compare(left, right);
}

export function isNewerPackageVersion(candidateVersion: string, currentVersion: string): boolean {
	const comparison = comparePackageVersions(candidateVersion, currentVersion);
	if (comparison !== undefined) {
		return comparison > 0;
	}
	return candidateVersion.trim() !== currentVersion.trim();
}

/** Release tag for a version string, with or without the leading "v". */
function toReleaseTag(version: string): string {
	return version.startsWith("v") ? version : `v${version}`;
}

/** URL of a release asset (e.g. the platform archive or SHA256SUMS) on the GitHub
 *  repo that hosts releases. The repo is derived from LATEST_VERSION_URL so an
 *  A_CODER_LATEST_VERSION_URL override redirects downloads alongside it. */
export function getGitHubReleaseDownloadUrl(version: string, assetName: string): string {
	const match = /https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\//.exec(LATEST_VERSION_URL);
	const repo = match?.[1] ?? INSTALLER_REPO;
	return `https://github.com/${repo}/releases/download/${toReleaseTag(version)}/${assetName}`;
}

function getVersionCheckDisabledSource(): LatestPiReleaseFailure | undefined {
	if (process.env.A_CODER_CLI_OFFLINE) {
		return { status: "disabled", source: "A_CODER_CLI_OFFLINE" };
	}
	if (process.env.A_CODER_CLI_SKIP_VERSION_CHECK) {
		return { status: "disabled", source: "A_CODER_CLI_SKIP_VERSION_CHECK" };
	}
	return undefined;
}

/** Epoch-seconds header as an ISO timestamp; undefined when absent or unparsable. */
function parseRateLimitReset(value: string | null): string | undefined {
	if (!value) return undefined;
	const seconds = Number(value);
	if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
	return new Date(seconds * 1000).toISOString();
}

interface LatestReleasePayload {
	tag_name?: unknown;
	// Fall back fields for the legacy a-coder-cli.dev shape, in case
	// A_CODER_LATEST_VERSION_URL points at an endpoint that returns it.
	version?: unknown;
	packageName?: unknown;
	note?: unknown;
}

function parseReleasePayload(url: string, data: LatestReleasePayload): LatestPiReleaseResult {
	const rawTag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
	// GitHub releases/latest returns tag_name ("vX.Y.Z"); strip the leading v.
	const fromTag = RELEASE_TAG_PATTERN.test(rawTag) ? rawTag.replace(/^v/, "") : undefined;
	if (rawTag && !fromTag) {
		return { status: "non-version-tag", tag: rawTag, url };
	}
	const fromField = typeof data.version === "string" && data.version.trim() ? data.version.trim() : undefined;
	const version = fromTag ?? fromField;
	if (!version) {
		return { status: "invalid-response", url };
	}
	const packageName =
		typeof data.packageName === "string" && data.packageName.trim() ? data.packageName.trim() : undefined;
	const note = typeof data.note === "string" && data.note.trim() ? data.note.trim() : undefined;
	return {
		status: "ok",
		release: {
			version,
			packageName,
			...(note ? { note } : {}),
		},
	};
}

/**
 * Look up the latest published release, keeping the failure reason. Never
 * throws: network errors, timeouts, bad statuses, and unparsable bodies all
 * come back as a typed result.
 */
export async function getLatestPiReleaseResult(
	currentVersion: string,
	options: { timeoutMs?: number } = {},
): Promise<LatestPiReleaseResult> {
	const disabled = getVersionCheckDisabledSource();
	if (disabled) return disabled;

	const url = LATEST_VERSION_URL;
	const authorization = authHeaders(url);
	let response: Response;
	try {
		response = await fetch(url, {
			headers: {
				"User-Agent": getPiUserAgent(currentVersion),
				accept: "application/vnd.github+json",
				...authorization,
			},
			signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_VERSION_CHECK_TIMEOUT_MS),
		});
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		return { status: "network-error", url, message };
	}

	if (!response.ok) {
		if (response.status === 403 || response.status === 429) {
			const resetAt = parseRateLimitReset(response.headers.get("x-ratelimit-reset"));
			return {
				status: "rate-limited",
				httpStatus: response.status,
				url,
				authenticated: "Authorization" in authorization,
				...(resetAt ? { resetAt } : {}),
			};
		}
		if (response.status === 404) {
			return { status: "not-found", httpStatus: response.status, url };
		}
		return { status: "http-error", httpStatus: response.status, url };
	}

	let data: LatestReleasePayload;
	try {
		data = (await response.json()) as LatestReleasePayload;
	} catch {
		return { status: "invalid-response", url };
	}
	return parseReleasePayload(url, data);
}

/** Latest release, or undefined on any failure. Callers that need the reason
 *  use getLatestPiReleaseResult instead. */
export async function getLatestPiRelease(
	currentVersion: string,
	options: { timeoutMs?: number } = {},
): Promise<LatestPiRelease | undefined> {
	const result = await getLatestPiReleaseResult(currentVersion, options);
	return result.status === "ok" ? result.release : undefined;
}

export async function getLatestPiVersion(
	currentVersion: string,
	options: { timeoutMs?: number } = {},
): Promise<string | undefined> {
	return (await getLatestPiRelease(currentVersion, options))?.version;
}

export async function checkForNewPiVersion(currentVersion: string): Promise<LatestPiRelease | undefined> {
	const latestRelease = await getLatestPiRelease(currentVersion);
	if (latestRelease && isNewerPackageVersion(latestRelease.version, currentVersion)) {
		return latestRelease;
	}
	return undefined;
}
