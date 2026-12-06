import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import ignore from "ignore";
import { basename, dirname, join, relative, resolve, sep } from "path";
import { CONFIG_DIR_NAME, getAgentDir, getBundledSkillsDir } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import { canonicalizePath, resolvePath } from "../utils/paths.ts";
import type { ResourceDiagnostic } from "./diagnostics.ts";
import { SOP_FILE_SUFFIX, validateSop } from "./sop.ts";
import { createSyntheticSourceInfo, type SourceInfo } from "./source-info.ts";

/**
 * Installers disambiguate a skill copied twice by suffixing its name with a
 * content hash (`hormozi-hooks--06b687c17c`). That is a file name, not a skill
 * name: left alone it adds a near-identical entry for every copy, which flattens
 * the ranking (identical documents everywhere) and bloats the prompt. Stripping
 * the suffix lets the ordinary name-collision rule keep one copy.
 */
const INSTALLER_SUFFIX = /--[0-9a-f]{8,}$/;

/** The skill name an installer meant, without its content-hash suffix. */
export function normalizeSkillName(name: string): string {
	// Only strip when something remains: a short hash-like name stays as authored.
	const stripped = name.replace(INSTALLER_SUFFIX, "");
	return stripped.length >= 3 ? stripped : name;
}

/** Max name length per spec */
const MAX_NAME_LENGTH = 64;

/** Max description length per spec */
const MAX_DESCRIPTION_LENGTH = 1024;

const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];

type IgnoreMatcher = ReturnType<typeof ignore>;

function toPosixPath(p: string): string {
	return p.split(sep).join("/");
}

function prefixIgnorePattern(line: string, prefix: string): string | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) return null;

	let pattern = line;
	let negated = false;

	if (pattern.startsWith("!")) {
		negated = true;
		pattern = pattern.slice(1);
	} else if (pattern.startsWith("\\!")) {
		pattern = pattern.slice(1);
	}

	if (pattern.startsWith("/")) {
		pattern = pattern.slice(1);
	}

	const prefixed = prefix ? `${prefix}${pattern}` : pattern;
	return negated ? `!${prefixed}` : prefixed;
}

function addIgnoreRules(ig: IgnoreMatcher, dir: string, rootDir: string): void {
	const relativeDir = relative(rootDir, dir);
	const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : "";

	for (const filename of IGNORE_FILE_NAMES) {
		const ignorePath = join(dir, filename);
		if (!existsSync(ignorePath)) continue;
		try {
			const content = readFileSync(ignorePath, "utf-8");
			const patterns = content
				.split(/\r?\n/)
				.map((line) => prefixIgnorePattern(line, prefix))
				.filter((line): line is string => Boolean(line));
			if (patterns.length > 0) {
				ig.add(patterns);
			}
		} catch {}
	}
}

export interface SkillFrontmatter {
	name?: string;
	description?: string;
	"disable-model-invocation"?: boolean;
	/**
	 * Tools pre-approved while the skill's instructions are active (easy-agent
	 * `allowed-tools` frontmatter). CSV string or string array; entries use the
	 * policy-rule syntax: bare tool names or `Tool(arg-glob)`.
	 */
	"allowed-tools"?: unknown;
	allowedTools?: unknown;
	/**
	 * gitignore-style path patterns (easy-agent `paths` frontmatter). When set,
	 * the skill stays out of the model-visible listing until a Read/Write/Edit/
	 * Find/Ls call in this session touches a matching path — activation is
	 * sticky for the rest of the session.
	 */
	paths?: unknown;
	[key: string]: unknown;
}

/**
 * Normalize the two spellings of the allowed-tools frontmatter value (CSV
 * string or string array) into a rules array. Returns undefined when absent
 * or when no usable entries were found.
 */
export function normalizeAllowedTools(value: unknown): string[] | undefined {
	const entries: string[] = [];
	if (typeof value === "string") {
		entries.push(...value.split(","));
	} else if (Array.isArray(value)) {
		for (const entry of value) {
			if (typeof entry === "string") entries.push(entry);
		}
	}
	const normalized = entries.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
	return normalized.length > 0 ? normalized : undefined;
}

/**
 * Normalize the `paths` frontmatter value (CSV string or string array of
 * gitignore-style patterns). Returns undefined when empty or unusable.
 */
export function normalizeSkillPaths(value: unknown): string[] | undefined {
	return normalizeAllowedTools(value);
}

export interface Skill {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	sourceInfo: SourceInfo;
	disableModelInvocation: boolean;
	/** Permission rules pre-approved while this skill is active (easy-agent `allowed-tools`). */
	allowedTools?: string[];
	/** gitignore-style patterns; non-empty = conditional skill (easy-agent `paths`). */
	paths?: string[];
}

export interface LoadSkillsResult {
	skills: Skill[];
	diagnostics: ResourceDiagnostic[];
}

export interface RankedSkill {
	skill: Skill;
	score: number;
}

/**
 * Lowercase alphanumeric runs; single characters carry no signal.
 *
 * Trailing plurals are folded so "pages" matches "page" — the request says what
 * the user wants, the description says what the thing does, and they rarely agree
 * on number. Folding both sides the same way keeps matching symmetric.
 */
function tokenizeForRanking(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length > 1)
		.map((token) => (token.length > 4 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token));
}

export interface RankedDocument<T> {
	item: T;
	score: number;
}

/**
 * Rank documents that carry a name and a description with BM25.
 *
 * Deterministic and model-free, which is why it can sit in front of a cache: an
 * identical query always yields an identical order, so the prompt prefix stays
 * byte-stable across runs. Name tokens are weighted above description tokens
 * because a name is the strongest statement of what a thing does.
 */
export function rankByQuery<T extends { name: string; description: string }>(
	documents: readonly T[],
	query: string,
	limit = 24,
	/**
	 * How much a name token counts against a description token. Skill names are
	 * written to be descriptive ("tiktok-comment-replies"), so they earn the boost;
	 * MCP server names are mostly literal ("desktop-browser"), where the same boost
	 * lets a coincidence in the name beat the description that actually fits.
	 */
	nameWeight = 3,
): RankedDocument<T>[] {
	if (documents.length === 0 || limit <= 0) return [];
	const terms = tokenizeForRanking(query);
	if (terms.length === 0) {
		return documents
			.slice()
			.sort((a, b) => a.name.localeCompare(b.name))
			.slice(0, limit)
			.map((item) => ({ item, score: 0 }));
	}

	const scored = documents.map((doc) => {
		const nameTokens = tokenizeForRanking(doc.name.replace(/-/g, " "));
		const descriptionTokens = tokenizeForRanking(doc.description);
		const frequency = new Map<string, number>();
		for (const token of nameTokens) frequency.set(token, (frequency.get(token) ?? 0) + nameWeight);
		for (const token of descriptionTokens) frequency.set(token, (frequency.get(token) ?? 0) + 1);
		return {
			item: doc,
			frequency,
			length: nameTokens.length * nameWeight + descriptionTokens.length,
		};
	});

	const averageLength = scored.reduce((sum, doc) => sum + doc.length, 0) / scored.length || 1;
	const documentFrequency = new Map<string, number>();
	for (const term of new Set(terms)) {
		let count = 0;
		for (const doc of scored) {
			if (doc.frequency.has(term)) count += 1;
		}
		documentFrequency.set(term, count);
	}

	const k1 = 1.2;
	const b = 0.75;
	const ranked = scored.map((doc) => {
		let score = 0;
		for (const term of terms) {
			const frequency = doc.frequency.get(term) ?? 0;
			if (frequency === 0) continue;
			const df = documentFrequency.get(term) ?? 0;
			const idf = Math.log(1 + (scored.length - df + 0.5) / (df + 0.5));
			score += idf * ((frequency * (k1 + 1)) / (frequency + k1 * (1 - b + (b * doc.length) / averageLength)));
		}
		return { item: doc.item, score };
	});

	ranked.sort((left, right) => right.score - left.score || left.item.name.localeCompare(right.item.name));
	const matched = ranked.filter((entry) => entry.score > 0);
	return (matched.length > 0 ? matched : ranked).slice(0, limit);
}

/**
 * Rank skills against a query. The shortlist that fits a System One `choice`
 * question (26 options) is built from this, and it is the fallback whenever no
 * decision model is reachable.
 */
export function rankSkills(skills: Skill[], query: string, limit = 24): RankedSkill[] {
	return rankByQuery(skills, query, limit).map((entry) => ({ skill: entry.item, score: entry.score }));
}

/**
 * Validate skill name per Agent Skills spec.
 * Returns array of validation error messages (empty if valid).
 */
function validateName(name: string): string[] {
	const errors: string[] = [];

	if (name.length > MAX_NAME_LENGTH) {
		errors.push(`name exceeds ${MAX_NAME_LENGTH} characters (${name.length})`);
	}

	if (!/^[a-z0-9-]+$/.test(name)) {
		errors.push(`name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)`);
	}

	if (name.startsWith("-") || name.endsWith("-")) {
		errors.push(`name must not start or end with a hyphen`);
	}

	if (name.includes("--")) {
		errors.push(`name must not contain consecutive hyphens`);
	}

	return errors;
}

/**
 * Validate description per Agent Skills spec.
 */
function validateDescription(description: string | undefined): string[] {
	const errors: string[] = [];

	if (!description || description.trim() === "") {
		errors.push("description is required");
	} else if (description.length > MAX_DESCRIPTION_LENGTH) {
		errors.push(`description exceeds ${MAX_DESCRIPTION_LENGTH} characters (${description.length})`);
	}

	return errors;
}

export interface LoadSkillsFromDirOptions {
	/** Directory to scan for skills */
	dir: string;
	/** Source identifier for these skills */
	source: string;
}

function createSkillSourceInfo(filePath: string, baseDir: string, source: string): SourceInfo {
	switch (source) {
		case "user":
			return createSyntheticSourceInfo(filePath, {
				source: "local",
				scope: "user",
				baseDir,
			});
		case "project":
			return createSyntheticSourceInfo(filePath, {
				source: "local",
				scope: "project",
				baseDir,
			});
		case "path":
			return createSyntheticSourceInfo(filePath, {
				source: "local",
				baseDir,
			});
		default:
			return createSyntheticSourceInfo(filePath, { source, baseDir });
	}
}

/**
 * Load skills from a directory.
 *
 * Discovery rules:
 * - if a directory contains SKILL.md, treat it as a skill root and do not recurse further
 * - otherwise, load direct .md children in the root
 * - recurse into subdirectories to find SKILL.md
 */
export function loadSkillsFromDir(options: LoadSkillsFromDirOptions): LoadSkillsResult {
	const { dir, source } = options;
	return loadSkillsFromDirInternal(dir, source, true);
}

function loadSkillsFromDirInternal(
	dir: string,
	source: string,
	includeRootFiles: boolean,
	ignoreMatcher?: IgnoreMatcher,
	rootDir?: string,
): LoadSkillsResult {
	const skills: Skill[] = [];
	const diagnostics: ResourceDiagnostic[] = [];

	if (!existsSync(dir)) {
		return { skills, diagnostics };
	}

	const root = rootDir ?? dir;
	const ig = ignoreMatcher ?? ignore();
	addIgnoreRules(ig, dir, root);

	try {
		const entries = readdirSync(dir, { withFileTypes: true });

		for (const entry of entries) {
			if (entry.name !== "SKILL.md") {
				continue;
			}

			const fullPath = join(dir, entry.name);

			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					isFile = statSync(fullPath).isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			if (!isFile || ig.ignores(relPath)) {
				continue;
			}

			const result = loadSkillFromFile(fullPath, source);
			if (result.skill) {
				skills.push(result.skill);
			}
			diagnostics.push(...result.diagnostics);
			return { skills, diagnostics };
		}

		for (const entry of entries) {
			if (entry.name.startsWith(".")) {
				continue;
			}

			// Skip node_modules to avoid scanning dependencies
			if (entry.name === "node_modules") {
				continue;
			}

			const fullPath = join(dir, entry.name);

			// For symlinks, check if they point to a directory and follow them
			let isDirectory = entry.isDirectory();
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					const stats = statSync(fullPath);
					isDirectory = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					// Broken symlink, skip it
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			const ignorePath = isDirectory ? `${relPath}/` : relPath;
			if (ig.ignores(ignorePath)) {
				continue;
			}

			if (isDirectory) {
				const subResult = loadSkillsFromDirInternal(fullPath, source, false, ig, root);
				skills.push(...subResult.skills);
				diagnostics.push(...subResult.diagnostics);
				continue;
			}

			if (!isFile || !includeRootFiles || !entry.name.endsWith(".md")) {
				continue;
			}

			const result = loadSkillFromFile(fullPath, source);
			if (result.skill) {
				skills.push(result.skill);
			}
			diagnostics.push(...result.diagnostics);
		}
	} catch {}

	return { skills, diagnostics };
}

function loadSkillFromFile(
	filePath: string,
	source: string,
): { skill: Skill | null; diagnostics: ResourceDiagnostic[] } {
	const diagnostics: ResourceDiagnostic[] = [];

	try {
		const rawContent = readFileSync(filePath, "utf-8");
		const { frontmatter } = parseFrontmatter<SkillFrontmatter>(rawContent);
		const skillDir = dirname(filePath);
		const parentDirName = basename(skillDir);

		// Validate description
		const descErrors = validateDescription(frontmatter.description);
		for (const error of descErrors) {
			diagnostics.push({ type: "warning", message: error, path: filePath });
		}

		// Use name from frontmatter, or fall back to parent directory name. Either
		// can carry an installer's content-hash suffix, which names the copy, not
		// the skill, so it is normalised before validation and collision checks.
		const name = normalizeSkillName(frontmatter.name || parentDirName);

		// Validate name
		const nameErrors = validateName(name);
		for (const error of nameErrors) {
			diagnostics.push({ type: "warning", message: error, path: filePath });
		}

		// Still load the skill even with warnings (unless description is completely missing)
		if (!frontmatter.description || frontmatter.description.trim() === "") {
			return { skill: null, diagnostics };
		}

		// SOP files (.sop.md) additionally get structural validation — warnings
		// only, they still load as ordinary skills.
		if (filePath.endsWith(SOP_FILE_SUFFIX)) {
			diagnostics.push(...validateSop(rawContent, filePath));
		}

		return {
			skill: {
				name,
				description: frontmatter.description,
				filePath,
				baseDir: skillDir,
				sourceInfo: createSkillSourceInfo(filePath, skillDir, source),
				disableModelInvocation: frontmatter["disable-model-invocation"] === true,
				allowedTools: normalizeAllowedTools(frontmatter["allowed-tools"] ?? frontmatter.allowedTools),
				paths: normalizeSkillPaths(frontmatter.paths),
			},
			diagnostics,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : "failed to parse skill file";
		diagnostics.push({ type: "warning", message, path: filePath });
		return { skill: null, diagnostics };
	}
}

/**
 * Format skills for inclusion in a system prompt.
 * Uses XML format per Agent Skills standard.
 * See: https://agentskills.io/integrate-skills
 *
 * Skills with disableModelInvocation=true are excluded from the prompt
 * (they can only be invoked explicitly via /skill:name commands).
 */
export function formatSkillsForPrompt(
	skills: Skill[],
	fileReadTool: "read" | "bash" = "read",
	hasSkillTool = false,
): string {
	const visibleSkills = skills.filter((s) => !s.disableModelInvocation);

	if (visibleSkills.length === 0) {
		return "";
	}

	const lines = [
		"\n\nThe following skills provide specialized instructions for specific tasks.",
		fileReadTool === "read"
			? "When a task matches a skill's description, invoke the skill tool with its name (plus an args string when the user gave details) when it is available; otherwise use the read tool to load its full instructions. Using the read tool to load a skill's file also works."
			: "Use bash to load a skill's file when the task matches its description.",
		"When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md) and use that absolute path in tool commands.",
		"",
		"<available_skills>",
	];

	for (const skill of visibleSkills) {
		lines.push("  <skill>");
		lines.push(`    <name>${escapeXml(skill.name)}</name>`);
		lines.push(`    <description>${escapeXml(skill.description)}</description>`);
		// With the skill tool the name is enough to load it, and a path per skill
		// is thousands of tokens across a library.
		if (!hasSkillTool) {
			lines.push(`    <location>${escapeXml(skill.filePath)}</location>`);
		}
		lines.push("  </skill>");
	}

	lines.push("</available_skills>");

	return lines.join("\n");
}

function escapeXml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

export interface LoadSkillsOptions {
	/** Working directory for project-local skills. */
	cwd: string;
	/** Agent config directory for global skills. */
	agentDir: string;
	/** Explicit skill paths (files or directories) */
	skillPaths: string[];
	/** Include default skills directories. */
	includeDefaults: boolean;
}

/**
 * Load skills from all configured locations.
 * Returns skills and any validation diagnostics.
 */
export function loadSkills(options: LoadSkillsOptions): LoadSkillsResult {
	const { agentDir, skillPaths, includeDefaults } = options;

	// Resolve agentDir - if not provided, use default from config
	const resolvedCwd = resolvePath(options.cwd);
	const resolvedAgentDir = resolvePath(agentDir ?? getAgentDir());

	const skillMap = new Map<string, Skill>();
	const realPathSet = new Set<string>();
	const allDiagnostics: ResourceDiagnostic[] = [];
	const collisionDiagnostics: ResourceDiagnostic[] = [];

	function addSkills(result: LoadSkillsResult) {
		allDiagnostics.push(...result.diagnostics);
		for (const skill of result.skills) {
			// Resolve symlinks to detect duplicate files
			const realPath = canonicalizePath(skill.filePath);

			// Skip silently if we've already loaded this exact file (via symlink)
			if (realPathSet.has(realPath)) {
				continue;
			}

			const existing = skillMap.get(skill.name);
			if (existing) {
				collisionDiagnostics.push({
					type: "collision",
					message: `name "${skill.name}" collision`,
					path: skill.filePath,
					collision: {
						resourceType: "skill",
						name: skill.name,
						winnerPath: existing.filePath,
						loserPath: skill.filePath,
					},
				});
			} else {
				skillMap.set(skill.name, skill);
				realPathSet.add(realPath);
			}
		}
	}

	if (includeDefaults) {
		addSkills(loadSkillsFromDirInternal(join(resolvedAgentDir, "skills"), "user", true));
		addSkills(loadSkillsFromDirInternal(resolve(resolvedCwd, CONFIG_DIR_NAME, "skills"), "project", true));
		// Bundled skills shipped with the package (e.g. Lemo-Opuscar) load last:
		// user/project skills of the same name override them.
		addSkills(loadSkillsFromDirInternal(getBundledSkillsDir(), "bundled", true));
	}

	const userSkillsDir = join(resolvedAgentDir, "skills");
	const projectSkillsDir = resolve(resolvedCwd, CONFIG_DIR_NAME, "skills");

	const isUnderPath = (target: string, root: string): boolean => {
		const normalizedRoot = resolve(root);
		if (target === normalizedRoot) {
			return true;
		}
		const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
		return target.startsWith(prefix);
	};

	const getSource = (resolvedPath: string): "user" | "project" | "path" => {
		if (!includeDefaults) {
			if (isUnderPath(resolvedPath, userSkillsDir)) return "user";
			if (isUnderPath(resolvedPath, projectSkillsDir)) return "project";
		}
		return "path";
	};

	for (const rawPath of skillPaths) {
		const resolvedPath = resolvePath(rawPath, resolvedCwd, { trim: true });
		if (!existsSync(resolvedPath)) {
			allDiagnostics.push({ type: "warning", message: "skill path does not exist", path: resolvedPath });
			continue;
		}

		try {
			const stats = statSync(resolvedPath);
			const source = getSource(resolvedPath);
			if (stats.isDirectory()) {
				addSkills(loadSkillsFromDirInternal(resolvedPath, source, true));
			} else if (stats.isFile() && resolvedPath.endsWith(".md")) {
				const result = loadSkillFromFile(resolvedPath, source);
				if (result.skill) {
					addSkills({ skills: [result.skill], diagnostics: result.diagnostics });
				} else {
					allDiagnostics.push(...result.diagnostics);
				}
			} else {
				allDiagnostics.push({ type: "warning", message: "skill path is not a markdown file", path: resolvedPath });
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "failed to read skill path";
			allDiagnostics.push({ type: "warning", message, path: resolvedPath });
		}
	}

	return {
		skills: Array.from(skillMap.values()),
		diagnostics: [...allDiagnostics, ...collisionDiagnostics],
	};
}
