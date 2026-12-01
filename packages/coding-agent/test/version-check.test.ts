import { afterEach, describe, expect, it, vi } from "vitest";
import {
	checkForNewPiVersion,
	comparePackageVersions,
	getLatestPiRelease,
	getLatestPiVersion,
	isNewerPackageVersion,
} from "../src/utils/version-check.ts";

const originalSkipVersionCheck = process.env.A_CODER_CLI_SKIP_VERSION_CHECK;
const originalOffline = process.env.A_CODER_CLI_OFFLINE;

afterEach(() => {
	vi.unstubAllGlobals();
	if (originalSkipVersionCheck === undefined) {
		delete process.env.A_CODER_CLI_SKIP_VERSION_CHECK;
	} else {
		process.env.A_CODER_CLI_SKIP_VERSION_CHECK = originalSkipVersionCheck;
	}
	if (originalOffline === undefined) {
		delete process.env.A_CODER_CLI_OFFLINE;
	} else {
		process.env.A_CODER_CLI_OFFLINE = originalOffline;
	}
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
			"https://api.github.com/repos/hamishfromatech/pi-mono/releases/latest",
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
