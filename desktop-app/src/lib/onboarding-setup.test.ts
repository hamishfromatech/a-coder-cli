import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformExtension } from "./platform-server";

const platformExtensionsMock = vi.fn();
const platformInfoMock = vi.fn();
const platformInstallExtensionMock = vi.fn();
const platformToggleExtensionMock = vi.fn();
const writeFileBase64Mock = vi.fn();

vi.mock("./platform-server", () => ({
	platformExtensions: (...args: unknown[]) => platformExtensionsMock(...args),
	platformInfo: (...args: unknown[]) => platformInfoMock(...args),
	platformInstallExtension: (...args: unknown[]) => platformInstallExtensionMock(...args),
	platformToggleExtension: (...args: unknown[]) => platformToggleExtensionMock(...args),
}));

vi.mock("./rpc", () => ({
	writeFileBase64: (...args: unknown[]) => writeFileBase64Mock(...args),
}));

import {
	buildOnboardingSuggestions,
	type OnboardingProfileInput,
} from "./onboarding-plan";
import { applyOnboardingSetup } from "./onboarding-setup";

function extension(name: string, enabled: boolean, extra: Partial<PlatformExtension> = {}): PlatformExtension {
	return {
		name,
		title: name[0]!.toUpperCase() + name.slice(1),
		description: "",
		category: "Workspace",
		tags: [],
		kind: "builtin",
		source: { kind: "builtin" },
		installed: true,
		enabled,
		loaded: enabled,
		required: false,
		builtIn: true,
		components: {},
		...extra,
	};
}

describe("applyOnboardingSetup", () => {
	beforeEach(() => {
		platformExtensionsMock.mockReset();
		platformInfoMock.mockReset();
		platformInstallExtensionMock.mockReset();
		platformToggleExtensionMock.mockReset();
		writeFileBase64Mock.mockReset();
		platformInfoMock.mockResolvedValue({ found: true, dataDir: "/tmp/a-coder-data", healthy: true });
		platformInstallExtensionMock.mockImplementation(async ({ source }: { source?: { path?: string } }) => ({
			extension: { name: "profile-assistant" },
			source,
		}));
		writeFileBase64Mock.mockResolvedValue(undefined);
		platformToggleExtensionMock.mockResolvedValue([]);
	});

	it("toggles selected extensions, trims optional ones and installs the profile plugin", async () => {
		platformExtensionsMock.mockResolvedValue({
			ok: true,
			extensions: [
				extension("cron", false),
				extension("browser", false),
				extension("documents", true),
				extension("office", true),
				extension("learn", true),
				extension("session", true, { required: true }),
			],
			marketplaces: [],
		});
		const profile: OnboardingProfileInput = {
			text: "I write a newsletter and want weekly reminders and a client portal.",
			links: ["https://example.com"],
			snapshots: [],
			voicePreference: "local",
		};
		const suggestions = buildOnboardingSuggestions(profile);
		const selected = suggestions.filter((suggestion) =>
			["profile-assistant", "scheduled-jobs", "web-presence", "minimal-focus"].includes(suggestion.id),
		);
		const progress: string[] = [];
		const result = await applyOnboardingSetup({ profile, selected, onProgress: () => undefined });
		expect(progress).toEqual([]);
		const toggles = platformToggleExtensionMock.mock.calls.map(([name, enabled]) => [name, enabled]);
		expect(toggles).toContainEqual(["cron", true]);
		expect(toggles).toContainEqual(["browser", true]);
		expect(toggles).toContainEqual(["office", false]);
		expect(toggles).toContainEqual(["learn", false]);
		// documents was requested by web-presence, so trim keeps it enabled.
		expect(toggles).not.toContainEqual(["documents", false]);
		expect(result.enabled).toEqual(expect.arrayContaining(["cron", "browser"]));
		expect(result.disabled).toEqual(expect.arrayContaining(["office", "learn"]));
		expect(result.plugin).toBe("profile-assistant");
		expect(result.errors).toEqual([]);
		expect(writeFileBase64Mock.mock.calls.length).toBeGreaterThanOrEqual(4);
		const paths = writeFileBase64Mock.mock.calls.map(([path]) => path as string);
		expect(paths).toContain("/tmp/a-coder-data/onboarding-plugins/profile-assistant/.claude-plugin/plugin.json");
		expect(paths).toContain("/tmp/a-coder-data/onboarding-plugins/profile-assistant/skills/profile-context/SKILL.md");
		expect(platformInstallExtensionMock).toHaveBeenCalledWith({
			source: { kind: "claude-local", path: "/tmp/a-coder-data/onboarding-plugins/profile-assistant" },
		});
	});

	it("skips already-installed plugins and required extensions", async () => {
		platformExtensionsMock.mockResolvedValue({
			ok: true,
			extensions: [
				extension("cron", true),
				extension("session", true, { required: true }),
				extension("profile-assistant", true, { kind: "claude", builtIn: false }),
			],
			marketplaces: [],
		});
		const profile: OnboardingProfileInput = { text: "I schedule weekly reports.", links: [], snapshots: [] };
		const selected = buildOnboardingSuggestions(profile).filter((suggestion) =>
			["profile-assistant", "scheduled-jobs"].includes(suggestion.id),
		);
		const result = await applyOnboardingSetup({ profile, selected });
		expect(platformToggleExtensionMock).not.toHaveBeenCalled();
		expect(writeFileBase64Mock).not.toHaveBeenCalled();
		expect(result.enabled).toEqual([]);
		expect(result.plugin).toBeUndefined();
		expect(result.items.some((item) => item.id === "plugin:profile-assistant" && item.status === "skipped")).toBe(true);
	});
});
