import { describe, expect, it } from "vitest";
import { APP_NAME } from "../src/config.ts";
import { formatSelfUpdateFailure } from "../src/package-manager-cli.ts";

const url = "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases/latest";

describe("self update failure messages", () => {
	it("explains an exhausted unauthenticated rate limit with its reset time", () => {
		const message = formatSelfUpdateFailure({
			status: "rate-limited",
			httpStatus: 403,
			url,
			authenticated: false,
			resetAt: "2026-01-01T00:00:00.000Z",
		});

		expect(message).toContain(`Could not determine latest ${APP_NAME} version.`);
		expect(message).toContain("unauthenticated API limit");
		expect(message).toContain("GitHub resets the limit at 2026-01-01 00:00 UTC.");
		expect(message).toContain("set GH_TOKEN (or GITHUB_TOKEN)");
		expect(message).toContain("wait for the reset");
	});

	it("omits the reset line when GitHub sent no reset header", () => {
		const message = formatSelfUpdateFailure({
			status: "rate-limited",
			httpStatus: 429,
			url,
			authenticated: false,
		});

		expect(message).toContain("unauthenticated API limit");
		expect(message).not.toContain("resets the limit");
	});

	it("does not blame the unauthenticated limit for a token rate limit", () => {
		const message = formatSelfUpdateFailure({
			status: "rate-limited",
			httpStatus: 403,
			url,
			authenticated: true,
			resetAt: "2026-01-01T00:00:00.000Z",
		});

		expect(message).toContain("rate limit for your token");
		expect(message).not.toContain("unauthenticated");
		expect(message).toContain("2026-01-01 00:00 UTC");
	});

	it("names the non-version tag holding Latest", () => {
		const message = formatSelfUpdateFailure({
			status: "non-version-tag",
			tag: "desktop-v0.80.217",
			url,
		});

		expect(message).toContain(`Could not determine latest ${APP_NAME} version.`);
		expect(message).toContain('tagged "desktop-v0.80.217"');
		expect(message).toContain("expected vX.Y.Z");
		expect(message).toContain("publish a vX.Y.Z release");
	});

	it("says the check was disabled rather than that it failed", () => {
		const offline = formatSelfUpdateFailure({ status: "disabled", source: "A_CODER_CLI_OFFLINE" });
		expect(offline).toContain("A_CODER_CLI_OFFLINE");
		expect(offline).toContain("--offline");

		const skipped = formatSelfUpdateFailure({
			status: "disabled",
			source: "A_CODER_CLI_SKIP_VERSION_CHECK",
		});
		expect(skipped).toContain("A_CODER_CLI_SKIP_VERSION_CHECK");
	});

	it("reports the remaining failure shapes", () => {
		expect(formatSelfUpdateFailure({ status: "not-found", httpStatus: 404, url })).toContain("HTTP 404");
		expect(formatSelfUpdateFailure({ status: "http-error", httpStatus: 500, url })).toContain("HTTP 500");
		expect(formatSelfUpdateFailure({ status: "invalid-response", url })).toContain("did not include a release tag");
		expect(formatSelfUpdateFailure({ status: "network-error", url, message: "fetch failed" })).toContain(
			`request to ${url} failed: fetch failed`,
		);
	});
});
