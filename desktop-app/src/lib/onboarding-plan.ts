/** Pure onboarding profile analysis: link extraction, suggestion cards and the
 *  personalized Claude plugin generated from the card selection. No Tauri or
 *  browser imports so this stays unit-testable. */

export interface ProfileLinkSnapshot {
	readonly url: string;
	readonly title?: string;
	readonly text?: string;
	readonly error?: string;
}

export interface OnboardingProfileInput {
	readonly text: string;
	readonly links: readonly string[];
	readonly snapshots: readonly ProfileLinkSnapshot[];
	readonly voicePreference?: "local" | "custom" | "skip";
}

export type SuggestionCategory =
	| "workspace"
	| "automation"
	| "content"
	| "development"
	| "communication"
	| "research"
	| "focus";

export interface OnboardingSuggestionActions {
	readonly enable?: readonly string[];
	readonly disable?: readonly string[];
	/** Include a tailored skill for this suggestion in the generated profile plugin. */
	readonly plugin?: boolean;
	/** Disable optional extensions that no selected card asked for. */
	readonly trimOptional?: boolean;
}

export interface OnboardingSuggestion {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly why: string;
	readonly category: SuggestionCategory;
	readonly actions: OnboardingSuggestionActions;
}

const URL_PATTERN =
	/https?:\/\/[^\s<>"'`)\]]+|(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?:\/[^\s<>"'`)\]]*)?/gi;
const COMMON_TLDS =
	/\.(?:com|io|dev|ai|org|net|co|app|me|tech|xyz|so|shop|store|agency|studio|design|site|online|info|biz|pro|us|uk|au|ca|de|fr|es|nl|in|social|link|bio|tv|gg)(?:[/?#:]|$)/i;

/** Extract http(s) links and bare domains from the profile answer. */
export function extractProfileUrls(text: string): string[] {
	const urls: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(URL_PATTERN)) {
		let raw = match[0].replace(/[.,;:!?]+$/g, "");
		if (!/^https?:\/\//i.test(raw)) raw = `https://${raw.replace(/^\/\//, "")}`;
		let url: URL;
		try {
			url = new URL(raw);
		} catch {
			continue;
		}
		const host = url.hostname.toLowerCase();
		if (!host.includes(".") && host !== "localhost") continue;
		if (!/^https?:\/\//i.test(match[0]) && !COMMON_TLDS.test(url.pathname === "/" ? host : `${host}${url.pathname}`) && !COMMON_TLDS.test(host)) {
			continue;
		}
		const normalized = url.toString().replace(/\/$/, "");
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		urls.push(normalized);
	}
	return urls;
}

function hostLabel(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}

function hasAny(corpus: string, pattern: RegExp): boolean {
	return pattern.test(corpus);
}

function firstEvidence(text: string, snapshots: readonly ProfileLinkSnapshot[], pattern: RegExp): string {
	// Prefer the user's own words over incidental words on a browsed page.
	if (pattern.test(text.toLowerCase())) return "From what you told me";
	for (const snapshot of snapshots) {
		if (snapshot.error) continue;
		const haystack = `${snapshot.title ?? ""} ${snapshot.text ?? ""}`.toLowerCase();
		if (pattern.test(haystack)) {
			return `From ${snapshot.title?.trim() || hostLabel(snapshot.url)}`;
		}
	}
	return "A useful default for your setup";
}

/** Build the detailed suggestion cards shown after the profile + link analysis. */
export function buildOnboardingSuggestions(input: OnboardingProfileInput): OnboardingSuggestion[] {
	const snapshotText = input.snapshots
		.filter((snapshot) => !snapshot.error)
		.map((snapshot) => `${snapshot.title ?? ""} ${snapshot.text ?? ""}`)
		.join(" ");
	const corpus = `${input.text} ${input.links.join(" ")} ${snapshotText}`.toLowerCase();
	const linkHosts = input.links.map(hostLabel).filter(Boolean);
	const linkEvidence = linkHosts.length > 0 ? `From ${linkHosts.slice(0, 3).join(", ")}` : "From what you told me";
	const suggestions: OnboardingSuggestion[] = [];

	suggestions.push({
		id: "profile-assistant",
		title: "A personal assistant that knows how you work",
		description:
			"I create a private profile plugin with your work context, preferences and this setup, so new sessions start with the right background instead of a blank slate.",
		why: "Always included — this is the context you just shared",
		category: "workspace",
		actions: { plugin: true },
	});

	suggestions.push({
		id: "scheduled-jobs",
		title: "Take recurring work off your plate",
		description:
			"Morning briefings, weekly reviews, content reminders, follow-ups and routine checks run on a schedule and land in history with results and costs.",
		why: firstEvidence(
			input.text,
			input.snapshots,
			/schedul|recurr|weekly|daily|monthly|routine|report|newsletter|follow.?up|reminder|calendar|digest/,
		),
		category: "automation",
		actions: { enable: ["cron"], plugin: true },
	});

	const webPattern =
		/website|site|blog|portfolio|social|instagram|linkedin|tiktok|youtube|twitter|x\.com|facebook|marketing|brand|seo|audience|content|newsletter|publish|post/;
	if (input.links.length > 0 || hasAny(corpus, webPattern)) {
		suggestions.push({
			id: "web-presence",
			title: "Keep your web and social presence moving",
			description:
				"Browse your site and profiles with the desktop browser, draft pages or posts, and keep recurring checks and updates in a routine.",
			why: linkEvidence,
			category: "content",
			actions: { enable: ["browser", "documents"], plugin: true },
		});
	}

	const contentPattern = /write|writing|blog|content|docs?|notes?|plan|design|sketch|wireframe|ui|ux|product|idea|story|script|copy|draft|editor/;
	if (hasAny(corpus, contentPattern) || suggestions.length < 4) {
		suggestions.push({
			id: "docs-canvas",
			title: "Think and draft in shared documents and canvases",
			description:
				"Plan in collaborative markdown documents, or sketch layouts and ideas together on a canvas before spending time building them.",
			why: firstEvidence(input.text, input.snapshots, contentPattern),
			category: "content",
			actions: { enable: ["documents"], plugin: true },
		});
	}

	const dataPattern = /dashboard|metrics?|data|analytics|tracker|tracking|spreadsheet|report|kpi|numbers?|finance|budget|inventory|sales/;
	if (hasAny(corpus, dataPattern)) {
		suggestions.push({
			id: "widgets",
			title: "Dashboards and small tools as widgets",
			description:
				"Build live HTML widgets for trackers, calculators and dashboards that stay in the right sidebar and remember their state.",
			why: firstEvidence(input.text, input.snapshots, dataPattern),
			category: "workspace",
			actions: { enable: ["widgets"], plugin: true },
		});
	}

	const codePattern =
		/\b(?:code|coding|developer|engineers?|software|programming|frontend|backend|api|github|git|deploy|devops|cto|web\s+dev)\b/;
	if (hasAny(corpus, codePattern)) {
		suggestions.push({
			id: "code-review",
			title: "Code, review and ship changes",
			description:
				"Work with files and terminal commands, review diffs with inline comments, and keep a focused edit → test → review loop in the IDE workspace.",
			why: firstEvidence(input.text, input.snapshots, codePattern),
			category: "development",
			actions: { enable: ["review", "terminal", "ide"], plugin: true },
		});
	}

	const teamPattern = /team|teamwork|collaborat|agency|client|clients|business|operations|ops|manage|staff|coworker|delegate|project|company|studio/;
	if (hasAny(corpus, teamPattern)) {
		suggestions.push({
			id: "office-team",
			title: "A team of coworkers for parallel work",
			description:
				"Set up Office coworkers and huddles to hand off tasks, run workflows in parallel and keep longer work moving while you focus elsewhere.",
			why: firstEvidence(input.text, input.snapshots, teamPattern),
			category: "communication",
			actions: { enable: ["office", "workflows"], plugin: true },
		});
	}

	const researchPattern = /research|market|competitor|seo|trend|news|learn|study|student|teacher|course|training|analysis/;
	if (hasAny(corpus, researchPattern)) {
		suggestions.push({
			id: "research-notes",
			title: "Research the web and turn it into notes",
			description:
				"Use the desktop browser to read sources, compare options and keep organized documents with summaries and next steps.",
			why: firstEvidence(input.text, input.snapshots, researchPattern),
			category: "research",
			actions: { enable: ["browser", "documents", ...(hasAny(corpus, /learn|study|student|teacher|course|training/) ? ["learn"] : [])], plugin: true },
		});
	}

	const automationPattern = /automat|workflow|browser|scrape|lead|outreach|repeat|boring|manual|data entry|form|process/;
	if (hasAny(corpus, automationPattern)) {
		suggestions.push({
			id: "recipes",
			title: "Turn repeatable browser work into recipes",
			description:
				"Save deterministic browser/desktop recipes for repetitive steps, with the computer planner loop available for exploratory work that needs judgment.",
			why: firstEvidence(input.text, input.snapshots, automationPattern),
			category: "automation",
			actions: { enable: ["browser", "workflows", "cron"], plugin: true },
		});
	}

	const voicePattern = /voice|speak|speaking|audio|podcast|transcri|record|call|dictat|hands.?free/;
	if ((input.voicePreference !== undefined && input.voicePreference !== "skip") || hasAny(corpus, voicePattern)) {
		suggestions.push({
			id: "voice-workflows",
			title: "Talk to A-Coder instead of typing",
			description:
				"Use speech-to-text for dictation and notes, and text-to-speech for hands-free calls and spoken replies.",
			why: hasAny(corpus, voicePattern)
				? firstEvidence(input.text, input.snapshots, voicePattern)
				: "From your voice preference",
			category: "communication",
			actions: { enable: ["voice"], plugin: true },
		});
	}

	suggestions.push({
		id: "minimal-focus",
		title: "Keep the workspace calm",
		description:
			"Turn off optional panels you did not pick (Office, Learn, Widgets, Documents, Review, Workflows) so the app stays focused on everyday work.",
		why: "Optional — select this if you prefer fewer panels",
		category: "focus",
		actions: { trimOptional: true },
	});

	return suggestions;
}

export interface ProfilePluginFile {
	readonly path: string;
	readonly content: string;
}

export interface ProfilePluginPlan {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly files: readonly ProfilePluginFile[];
}

function yamlString(value: string): string {
	return JSON.stringify(value.replace(/\s+/g, " ").trim());
}

/** Build the Claude plugin written into the platform data dir and installed at setup. */
export function buildProfilePluginPlan(
	input: OnboardingProfileInput,
	selected: readonly OnboardingSuggestion[],
): ProfilePluginPlan | null {
	const skillSuggestions = selected.filter((suggestion) => suggestion.actions.plugin === true);
	if (skillSuggestions.length === 0) return null;
	const name = "profile-assistant";
	const title = "My A-Coder Profile";
	const description = "Personal work context, preferences and tailored workflow skills from onboarding.";
	const profileText = input.text.trim().slice(0, 4000) || "(No written profile was provided.)";
	const links = input.links.length > 0 ? input.links.map((url) => `- ${url}`).join("\n") : "- (none provided)";
	const files: ProfilePluginFile[] = [];
	files.push({
		path: ".claude-plugin/plugin.json",
		content: `${JSON.stringify(
			{
				name,
				displayName: title,
				description,
				version: "1.0.0",
				author: "A-Coder Desktop",
				category: "Productivity",
				tags: ["onboarding", "profile", "workflow"],
				keywords: ["profile", "onboarding", "assistant"],
				skills: "./skills",
			},
			null,
			2,
		)}\n`,
	});
	files.push({
		path: "skills/profile-context/SKILL.md",
		content: `---\nname: "profile-context"\ndescription: ${yamlString("Use the user's onboarding profile and working preferences when helping them.")}\n---\n\n# User profile and working preferences\n\nUse this context when starting work, making suggestions or choosing a workflow. Keep it private and update it only when the user asks.\n\n## What the user told A-Coder\n\n${profileText}\n\n## Links and profiles they shared\n\n${links}\n\n## Selected setup focus\n\n${skillSuggestions.map((suggestion) => `- ${suggestion.title} — ${suggestion.description}`).join("\n")}\n`,
	});
	for (const suggestion of skillSuggestions) {
		files.push({
			path: `skills/${suggestion.id}/SKILL.md`,
			content: `---\nname: ${yamlString(suggestion.id)}\ndescription: ${yamlString(suggestion.description)}\n---\n\n# ${suggestion.title}\n\n${suggestion.description}\n\n## When to use it\n\n${suggestion.why}\n\n## User context\n\n${profileText}\n`,
		});
	}
	return { name, title, description, files };
}
