import { describe, expect, it } from "vitest";
import {
	buildOnboardingSuggestions,
	buildProfilePluginPlan,
	extractProfileUrls,
	type OnboardingProfileInput,
} from "./onboarding-plan";

describe("extractProfileUrls", () => {
	it("extracts http links and bare domains, removing trailing punctuation and duplicates", () => {
		const urls = extractProfileUrls(
			"My site is example.com/blog. Also https://www.instagram.com/studio, and www.linkedin.com/in/me). Repeat example.com/blog and ignore e.g. this sentence.",
		);
		expect(urls).toEqual([
			"https://example.com/blog",
			"https://www.instagram.com/studio",
			"https://www.linkedin.com/in/me",
		]);
	});
});

describe("buildOnboardingSuggestions", () => {
	it("builds relevant cards from the profile text, links and browsed pages", () => {
		const profile: OnboardingProfileInput = {
			text: "I run a design studio and write content for clients; I want help with code for our website, weekly reports and social posts.",
			links: ["https://example.com"],
			snapshots: [{ url: "https://example.com", title: "Studio", text: "Design, branding and web development." }],
			voicePreference: "local",
		};
		const suggestions = buildOnboardingSuggestions(profile);
		const ids = suggestions.map((suggestion) => suggestion.id);
		expect(ids).toContain("profile-assistant");
		expect(ids).toContain("scheduled-jobs");
		expect(ids).toContain("web-presence");
		expect(ids).toContain("code-review");
		expect(ids).toContain("office-team");
		expect(ids).toContain("voice-workflows");
		expect(ids).toContain("minimal-focus");
		expect(suggestions.find((suggestion) => suggestion.id === "code-review")?.actions.enable).toContain("review");
		expect(suggestions.find((suggestion) => suggestion.id === "minimal-focus")?.actions.trimOptional).toBe(true);
	});

	it("does not infer coding from incidental page words and cites the user before a snapshot", () => {
		const profile: OnboardingProfileInput = {
			text: "I run a small design studio and want help writing proposals, weekly reports and posting to our site and Instagram.",
			links: ["https://example.com", "https://www.instagram.com/example"],
			snapshots: [
				{ url: "https://example.com", title: "Example Domain", text: "Documentation examples and operations." },
				{ url: "https://www.instagram.com/example", title: "Instagram", text: "Download the app to share posts." },
			],
			voicePreference: "local",
		};
		const suggestions = buildOnboardingSuggestions(profile);
		expect(suggestions.map((suggestion) => suggestion.id)).not.toContain("code-review");
		expect(suggestions.find((suggestion) => suggestion.id === "docs-canvas")?.why).toBe("From what you told me");
	});

	it("keeps a useful baseline when the profile is empty", () => {
		const suggestions = buildOnboardingSuggestions({ text: "", links: [], snapshots: [] });
		expect(suggestions.map((suggestion) => suggestion.id)).toEqual(
			expect.arrayContaining(["profile-assistant", "scheduled-jobs", "docs-canvas"]),
		);
		expect(suggestions.some((suggestion) => suggestion.id === "voice-workflows")).toBe(false);
	});
});

describe("buildProfilePluginPlan", () => {
	it("creates a Claude plugin manifest and one skill per selected plugin suggestion", () => {
		const profile: OnboardingProfileInput = {
			text: "I write a newsletter and manage client projects.",
			links: ["https://example.com"],
			snapshots: [],
			voicePreference: "skip",
		};
		const selected = buildOnboardingSuggestions(profile).filter((suggestion) =>
			["profile-assistant", "docs-canvas"].includes(suggestion.id),
		);
		const plan = buildProfilePluginPlan(profile, selected);
		expect(plan).not.toBeNull();
		expect(plan?.name).toBe("profile-assistant");
		const manifest = plan?.files.find((file) => file.path === ".claude-plugin/plugin.json");
		expect(manifest?.content).toContain('"skills": "./skills"');
		const skillPaths = plan?.files.filter((file) => file.path.endsWith("SKILL.md")).map((file) => file.path) ?? [];
		expect(skillPaths).toEqual(
			expect.arrayContaining([
				"skills/profile-context/SKILL.md",
				"skills/docs-canvas/SKILL.md",
				"skills/profile-assistant/SKILL.md",
			]),
		);
		expect(plan?.files.find((file) => file.path === "skills/docs-canvas/SKILL.md")?.content).toContain(
			"I write a newsletter",
		);
	});

	it("returns null when nothing selected contributes a skill", () => {
		const profile: OnboardingProfileInput = { text: "", links: [], snapshots: [] };
		const selected = buildOnboardingSuggestions(profile).filter((suggestion) => suggestion.id === "minimal-focus");
		expect(buildProfilePluginPlan(profile, selected)).toBeNull();
	});
});
