import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	checkForNewPiVersion,
	comparePackageVersions,
	getLatestPiRelease,
	getLatestPiReleaseResult,
	getLatestPiVersion,
	isNewerPackageVersion,
} from "../src/utils/version-check.ts";

const originalSkipVersionCheck = process.env.A_CODER_CLI_SKIP_VERSION_CHECK;
const originalOffline = process.env.A_CODER_CLI_OFFLINE;
const originalGhToken = process.env.GH_TOKEN;
const originalGithubToken = process.env.GITHUB_TOKEN;

function restoreEnv(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete process.env[name];
	} else {
		process.env[name] = value;
	}
}

beforeEach(() => {
	// The local environment must not leak a token into the header assertions.
	delete process.env.GH_TOKEN;
	delete process.env.GITHUB_TOKEN;
});

afterEach(() => {
	vi.unstubAllGlobals();
	restoreEnv("A_CODER_CLI_SKIP_VERSION_CHECK", originalSkipVersionCheck);
	restoreEnv("A_CODER_CLI_OFFLINE", originalOffline);
	restoreEnv("GH_TOKEN", originalGhToken);
	restoreEnv("GITHUB_TOKEN", originalGithubToken);
});

describe("version checks", () => {
	it("compares package versions", () => {
		expect(comparePackageVersions("0.70.6", "0.70.5")).toBeGreaterThan(0);
		expect(comparePackageVersions("0.70.5", "0.70.5")).toBe(0);
		expect(comparePackageVersions("0.70.4", "0.70.5")).toBeLessThan(0);
		expect(comparePackageVersions("5.0.0-beta.20", "5.0.0-beta.9")).toBeGreaterThan(0);
		expect(isNewerPackageVersion("0.70.5", "0.70.5")).toBe(false);
		expect(isNewerPackageVersion("0.70.6", "0.70.5")).toBe(true);
	});

	it("returns only newer versions", async () => {
		const fetchMock = vi.fn(async () => Response.json({ version: "1.2.3" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(checkForNewPiVersion("1.2.3")).resolves.toBeUndefined();
		await expect(checkForNewPiVersion("1.2.2")).resolves.toEqual({ version: "1.2.3" });
	});

	it("uses the GitHub releases api with a pi user agent", async () => {
		const fetchMock = vi.fn(async () => Response.json({ version: "1.2.4" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiVersion("1.2.3")).resolves.toBe("1.2.4");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
			expect.objectContaining({
				headers: expect.objectContaining({
					"User-Agent": expect.stringMatching(/^a-coder-cli\/1\.2\.3 /),
					accept: "application/vnd.github+json",
				}),
			}),
		);
	});

	it("parses the version from the release tag_name (stripping the leading v)", async () => {
		const fetchMock = vi.fn(async () => Response.json({ tag_name: "v1.2.5" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiRelease("1.2.3")).resolves.toEqual({ version: "1.2.5" });
		await expect(getLatestPiVersion("1.2.3")).resolves.toBe("1.2.5");
	});

	it("ignores non-version tags such as desktop-only releases", async () => {
		const fetchMock = vi.fn(async () => Response.json({ tag_name: "desktop-v0.80.217" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiRelease("0.80.216")).resolves.toBeUndefined();
		await expect(checkForNewPiVersion("0.80.216")).resolves.toBeUndefined();
	});

	it("reports an update for a normal release tag", async () => {
		const fetchMock = vi.fn(async () => Response.json({ tag_name: "v0.80.218" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiRelease("0.80.217")).resolves.toEqual({ version: "0.80.218" });
		await expect(checkForNewPiVersion("0.80.217")).resolves.toEqual({ version: "0.80.218" });
	});

	it("does not report a prerelease-shaped tag as an update", async () => {
		// semver.valid accepts "0.80.218-rc.1", but only a plain release tag is
		// a version the updater should offer.
		const fetchMock = vi.fn(async () => Response.json({ tag_name: "v0.80.218-rc.1" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiRelease("0.80.217")).resolves.toBeUndefined();
	});

	it("returns the active package metadata from the version check api", async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({
				packageName: "@new-scope/pi",
				version: "1.2.4",
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiRelease("1.2.3")).resolves.toEqual({
			packageName: "@new-scope/pi",
			version: "1.2.4",
		});
	});

	it("returns update notes from the version check api", async () => {
		const fetchMock = vi.fn(async () => Response.json({ note: " **Read this** ", version: "1.2.4" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiRelease("1.2.3")).resolves.toEqual({ note: "**Read this**", version: "1.2.4" });
	});

	it("skips api calls when version checks are disabled", async () => {
		process.env.A_CODER_CLI_SKIP_VERSION_CHECK = "1";
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestPiVersion("1.2.3")).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("version check results", () => {
	it("returns the parsed release on success", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({ tag_name: "v1.2.5", packageName: "@new-scope/pi", note: " note ", html_url: "x" }),
			),
		);

		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "ok",
			release: { version: "1.2.5", packageName: "@new-scope/pi", note: "note" },
		});
	});

	it("reports a disabled check instead of pretending the lookup failed", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		process.env.A_CODER_CLI_SKIP_VERSION_CHECK = "1";
		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "disabled",
			source: "A_CODER_CLI_SKIP_VERSION_CHECK",
		});

		delete process.env.A_CODER_CLI_SKIP_VERSION_CHECK;
		process.env.A_CODER_CLI_OFFLINE = "1";
		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "disabled",
			source: "A_CODER_CLI_OFFLINE",
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("reports a rate limit with the reset time", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
						status: 403,
						headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1767225600" },
					}),
			),
		);

		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "rate-limited",
			httpStatus: 403,
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
			authenticated: false,
			resetAt: new Date(1767225600 * 1000).toISOString(),
		});
	});

	it("reports a rate limit without a reset header", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 429 })),
		);

		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "rate-limited",
			httpStatus: 429,
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
			authenticated: false,
		});
	});

	it("reports a missing release as not-found", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 404 })),
		);

		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "not-found",
			httpStatus: 404,
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
		});
	});

	it("names a non-version tag", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ tag_name: "desktop-v0.80.217" })),
		);

		await expect(getLatestPiReleaseResult("0.80.217")).resolves.toEqual({
			status: "non-version-tag",
			tag: "desktop-v0.80.217",
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
		});
	});

	it("reports other http failures and unparsable bodies", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 500 })),
		);
		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "http-error",
			httpStatus: 500,
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("not json", { status: 200 })),
		);
		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "invalid-response",
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ html_url: "x" })),
		);
		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "invalid-response",
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
		});
	});

	it("reports network failures and timeouts", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("fetch failed");
			}),
		);

		await expect(getLatestPiReleaseResult("1.2.3")).resolves.toEqual({
			status: "network-error",
			url: "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest",
			message: "fetch failed",
		});
	});

	it("sends a GitHub token when one is set", async () => {
		process.env.GH_TOKEN = "ghs_example";
		const fetchMock = vi.fn(async () => Response.json({ tag_name: "v1.2.5" }));
		vi.stubGlobal("fetch", fetchMock);

		await getLatestPiReleaseResult("1.2.3");
		expect(fetchMock).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: "Bearer ghs_example" }),
			}),
		);
	});

	it("omits Authorization without a token", async () => {
		const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tag_name: "v1.2.5" }));
		vi.stubGlobal("fetch", fetchMock);

		await getLatestPiReleaseResult("1.2.3");
		const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
		expect(headers.Authorization).toBeUndefined();
	});
});
