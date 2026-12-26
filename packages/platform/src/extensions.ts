// Extension marketplace and Claude Code plugin support. The platform's internal plugin engine still calls its
// installable units "plugins"; this module exposes them to owners as extensions and adds a second kind: Claude Code
// plugins (`.claude-plugin/plugin.json`) installed into `<dataDir>/extensions/claude`.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { PluginSource } from "@earendil-works/chord/plugins";

const execFileAsync = promisify(execFile);
const CLAUDE_MANIFEST = join(".claude-plugin", "plugin.json");
const CLAUDE_MARKETPLACE_MANIFEST = join(".claude-plugin", "marketplace.json");
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*$/;

export type ExtensionKind = "builtin" | "community" | "claude";
export type ExtensionCategory =
	| "Workspace"
	| "Communication"
	| "Automation"
	| "Platform"
	| "Development"
	| "Productivity"
	| "Community";

export type ExtensionComponents = {
	readonly facets?: readonly string[];
	readonly skills?: number;
	readonly commands?: number;
	readonly agents?: number;
	readonly hooks?: number;
	readonly mcpServers?: number;
};

export type ExtensionSourceInfo =
	| { readonly kind: "builtin" }
	| { readonly kind: "link"; readonly folder: string }
	| { readonly kind: "git"; readonly git: string; readonly ref: string }
	| { readonly kind: "npm"; readonly npm: string; readonly version: string }
	| { readonly kind: "claude-local"; readonly path: string }
	| { readonly kind: "claude-git"; readonly git: string; readonly ref: string }
	| { readonly kind: "claude-marketplace"; readonly marketplace: string; readonly name: string };

export type ExtensionEntry = {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category: ExtensionCategory;
	readonly tags: readonly string[];
	readonly kind: ExtensionKind;
	readonly source: ExtensionSourceInfo;
	readonly installed: boolean;
	readonly enabled: boolean;
	readonly loaded: boolean;
	readonly required: boolean;
	readonly builtIn: boolean;
	readonly folder?: string;
	readonly components: ExtensionComponents;
	readonly updateAvailable?: boolean;
};

export type ClaudePluginSource =
	| { readonly kind: "claude-local"; readonly path: string }
	| { readonly kind: "claude-git"; readonly git: string; readonly ref: string };

export type ClaudePluginManifest = {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category?: string;
	readonly tags: readonly string[];
	readonly keywords: readonly string[];
	readonly homepage?: string;
	readonly repository?: string;
	readonly license?: string;
	readonly paths: {
		readonly skills?: string;
		readonly commands?: string;
		readonly agents?: string;
		readonly hooks?: string;
		readonly mcpServers?: string;
	};
};

export type ClaudePluginInfo = {
	readonly folder: string;
	readonly manifest: ClaudePluginManifest;
	readonly components: ExtensionComponents;
};

export type ClaudePluginRecord = {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category?: string;
	readonly tags: readonly string[];
	readonly source: ClaudePluginSource;
	readonly marketplace?: { readonly id: string; readonly name: string };
	readonly installedAt: string;
	readonly updatedAt?: string;
	readonly enabled: boolean;
	readonly components: ExtensionComponents;
};

export type MarketplaceSource = {
	readonly id: string;
	readonly name: string;
	readonly url: string;
	readonly addedAt: string;
};

export type MarketplacePluginSource =
	| { readonly kind: "claude-local"; readonly path: string }
	| { readonly kind: "claude-git"; readonly git: string; readonly ref: string };

export type MarketplaceEntry = {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category?: string;
	readonly tags: readonly string[];
	readonly marketplaceId: string;
	readonly marketplaceName: string;
	readonly source: ExtensionSourceInfo | MarketplacePluginSource | string;
	readonly installed: boolean;
	readonly installedVersion?: string;
	readonly enabled?: boolean;
};

export type MarketplaceList = {
	readonly entries: readonly MarketplaceEntry[];
	readonly sources: readonly MarketplaceSource[];
	readonly errors: readonly { readonly marketplaceId: string; readonly error: string }[];
};

export type BuiltinExtensionDefinition = {
	readonly title: string;
	readonly description: string;
	readonly category: ExtensionCategory;
	readonly tags: readonly string[];
	readonly hidden?: boolean;
};

/** User-facing names, descriptions and categories for the platform's built-in features. */
export const BUILTIN_EXTENSION_CATALOG: Readonly<Record<string, BuiltinExtensionDefinition>> = {
	ide: {
		title: "IDE",
		description: "Code editor, file explorer, quick open, search, Git and artifact previews.",
		category: "Workspace",
		tags: ["editor", "files", "git", "monaco"],
	},
	voice: {
		title: "Voice",
		description: "Speech-to-text, text-to-speech and voice calls over the platform session.",
		category: "Communication",
		tags: ["speech", "audio", "calls"],
	},
	browser: {
		title: "Browser",
		description: "Embedded browser tabs with history, permissions and agent browser controls.",
		category: "Workspace",
		tags: ["web", "tabs", "browser"],
	},
	terminal: {
		title: "Terminal & Open Terminal",
		description: "Integrated terminal plus Open Terminal and Docker sandbox management.",
		category: "Workspace",
		tags: ["shell", "pty", "docker", "sandbox"],
	},
	office: {
		title: "Office",
		description: "Coworkers, rooms, huddles, tasks and the animated office floor.",
		category: "Productivity",
		tags: ["teams", "huddles", "coworkers"],
	},
	workflows: {
		title: "Workflows & Tasks",
		description: "Running sub-agents, workflow runs and task controls.",
		category: "Automation",
		tags: ["agents", "tasks", "workflows"],
	},
	review: {
		title: "Review",
		description: "Git review workspace, branch diffs, turn review and inline comments.",
		category: "Development",
		tags: ["git", "diff", "comments"],
	},
	learn: {
		title: "Learn",
		description: "Guided lessons, exercises and lesson progress tracking.",
		category: "Productivity",
		tags: ["skills", "lessons", "training"],
	},
	cron: {
		title: "Scheduled jobs",
		description: "Recurring and one-shot scheduled agent jobs with run history.",
		category: "Automation",
		tags: ["cron", "schedule", "durable"],
	},
	widgets: {
		title: "Widgets",
		description: "Sandboxed HTML widgets with persistent state and a strict CSP frame.",
		category: "Workspace",
		tags: ["html", "dashboard", "sandbox"],
	},
	documents: {
		title: "Documents & Canvases",
		description: "Collaborative markdown documents, canvases, comments and presence.",
		category: "Productivity",
		tags: ["docs", "canvas", "comments"],
	},
	reach: {
		title: "Reach & Remote Access",
		description: "Local, Tailscale and Cloudflare Tunnel access with pairing and QR codes.",
		category: "Platform",
		tags: ["remote", "tunnel", "tailscale", "cloudflare"],
	},
	pwa: {
		title: "PWA",
		description: "Installable web shell with authenticated sessions and chat.",
		category: "Platform",
		tags: ["web", "mobile", "pwa"],
	},
	signin: {
		title: "Sign-in",
		description: "People, groups, invites, pairing and device sessions.",
		category: "Platform",
		tags: ["auth", "identity", "devices"],
	},
	maintenance: {
		title: "Backup & Vault",
		description: "Backup snapshots, restore points and encrypted secrets storage.",
		category: "Platform",
		tags: ["backup", "restore", "secrets"],
	},
	machines: {
		title: "Machines & Forwards",
		description: "Remote machines, SSH/cloud definitions and port forwards.",
		category: "Platform",
		tags: ["ssh", "ports", "remote"],
	},
	observability: {
		title: "Observability",
		description: "Platform logs, metrics, traces and diagnostics.",
		category: "Platform",
		tags: ["logs", "metrics", "tracing"],
	},
	things: {
		title: "Things",
		description: "Workspace records, kinds, roles and ticks.",
		category: "Platform",
		tags: ["data", "workspace", "records"],
	},
	control: {
		title: "Control",
		description: "Extension list/check/install/toggle, approvals and agent tool routes.",
		category: "Platform",
		tags: ["control", "automation", "approvals"],
	},
	session: {
		title: "Sessions",
		description: "Session workers, transcripts, live follow, search and attachments.",
		category: "Platform",
		tags: ["sessions", "workers", "chat"],
	},
	features: {
		title: "Feature catalogue",
		description: "Internal catalogue of migrated fork features.",
		category: "Platform",
		tags: ["internal"],
		hidden: true,
	},
	hello: {
		title: "Hello",
		description: "Sample extension with example facets.",
		category: "Development",
		tags: ["sample", "internal"],
		hidden: true,
	},
	web: {
		title: "Web facets",
		description: "Internal web facet publication support.",
		category: "Platform",
		tags: ["internal"],
		hidden: true,
	},
};

type ClaudeMarketplaceRaw = {
	readonly name?: unknown;
	readonly owner?: unknown;
	readonly plugins?: unknown;
};

type MarketplacePluginRecord = {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category?: string;
	readonly tags: readonly string[];
	readonly source: unknown;
};

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function stringList(value: unknown): string[] {
	if (typeof value === "string") return value.trim() === "" ? [] : [value.trim()];
	if (!Array.isArray(value)) return [];
	return value
		.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
		.map((entry) => entry.trim());
}

function authorName(value: unknown): string | undefined {
	const direct = stringField(value);
	if (direct !== undefined) return direct;
	if (isObject(value)) return stringField(value.name);
	return undefined;
}

function sanitizeName(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function assertSafeName(name: string, what: string): string {
	if (name === "" || !SAFE_NAME.test(name)) {
		throw new Error(`${what} "${name}" is not a valid extension name`);
	}
	return name;
}

function validateRelativePath(root: string, value: string | undefined, fallback: string): string | undefined {
	const relativePath = value ?? fallback;
	if (isAbsolute(relativePath)) throw new Error(`Claude plugin component path must be relative: ${relativePath}`);
	const full = resolve(root, relativePath);
	const rel = relative(root, full);
	if (rel === "" || rel === ".") return full;
	if (rel.startsWith("..") || isAbsolute(rel)) {
		throw new Error(`Claude plugin component path escapes the plugin folder: ${relativePath}`);
	}
	return full;
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

async function walkFiles(root: string, predicate: (path: string) => boolean): Promise<string[]> {
	if (!(await exists(root))) return [];
	const info = await stat(root);
	if (info.isFile()) return predicate(root) ? [root] : [];
	const found: string[] = [];
	const entries = await readdir(root, { withFileTypes: true });
	for (const entry of entries) {
		if (entry.name === "node_modules" || entry.name === ".git") continue;
		const full = join(root, entry.name);
		if (entry.isDirectory()) found.push(...(await walkFiles(full, predicate)));
		else if (entry.isFile() && predicate(full)) found.push(full);
	}
	return found;
}

async function countHooks(path: string | undefined): Promise<number> {
	if (path === undefined || !(await exists(path))) return 0;
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		const hooks = isObject(parsed) && isObject(parsed.hooks) ? parsed.hooks : parsed;
		if (!isObject(hooks)) return 0;
		let count = 0;
		for (const value of Object.values(hooks)) {
			if (!Array.isArray(value)) continue;
			for (const matcher of value) {
				if (!isObject(matcher)) continue;
				const entries = Array.isArray(matcher.hooks) ? matcher.hooks : [];
				count += entries.length;
			}
		}
		return count;
	} catch {
		return 0;
	}
}

async function countMcpServers(path: string | undefined): Promise<number> {
	if (path === undefined || !(await exists(path))) return 0;
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		if (!isObject(parsed)) return 0;
		const servers = isObject(parsed.mcpServers) ? parsed.mcpServers : parsed;
		return Object.keys(servers).length;
	} catch {
		return 0;
	}
}

function parseClaudeManifest(raw: unknown, folder: string): ClaudePluginManifest {
	if (!isObject(raw)) throw new Error(`${CLAUDE_MANIFEST} must be a JSON object`);
	const name = assertSafeName(stringField(raw.name) ?? basename(folder), "Claude plugin");
	const title = stringField(raw.displayName) ?? stringField(raw.title) ?? name;
	const description = stringField(raw.description) ?? "";
	const keywords = stringList(raw.keywords);
	const tags = [...new Set([...stringList(raw.tags), ...keywords])];
	const paths = {
		skills: validateRelativePath(folder, stringField(raw.skills), "skills"),
		commands: validateRelativePath(folder, stringField(raw.commands), "commands"),
		agents: validateRelativePath(folder, stringField(raw.agents), "agents"),
		hooks: validateRelativePath(folder, stringField(raw.hooks), "hooks/hooks.json"),
		mcpServers: validateRelativePath(folder, stringField(raw.mcpServers), ".mcp.json"),
	};
	const author = authorName(raw.author);
	const version = stringField(raw.version);
	const category = stringField(raw.category);
	const homepage = stringField(raw.homepage);
	const repository =
		stringField(raw.repository) ?? (isObject(raw.repository) ? stringField(raw.repository.url) : undefined);
	const license = stringField(raw.license);
	return {
		name,
		title,
		description,
		...(version === undefined ? {} : { version }),
		...(author === undefined ? {} : { author }),
		...(category === undefined ? {} : { category }),
		tags,
		keywords,
		...(homepage === undefined ? {} : { homepage }),
		...(repository === undefined ? {} : { repository }),
		...(license === undefined ? {} : { license }),
		paths,
	};
}

/** Reads and validates a Claude Code plugin folder, including a summary of its components. */
export async function inspectClaudePlugin(folder: string): Promise<ClaudePluginInfo> {
	const root = resolve(folder);
	const manifestPath = join(root, CLAUDE_MANIFEST);
	let raw: unknown;
	try {
		raw = JSON.parse(await readFile(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(
			`not a Claude plugin: could not read ${manifestPath} (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	const manifest = parseClaudeManifest(raw, root);
	const skills = (await walkFiles(manifest.paths.skills ?? root, (file) => basename(file) === "SKILL.md")).length;
	const commands = (await walkFiles(manifest.paths.commands ?? root, (file) => extname(file).toLowerCase() === ".md"))
		.length;
	const agents = (await walkFiles(manifest.paths.agents ?? root, (file) => extname(file).toLowerCase() === ".md"))
		.length;
	const hooks = await countHooks(manifest.paths.hooks);
	const mcpServers = await countMcpServers(manifest.paths.mcpServers);
	return {
		folder: root,
		manifest,
		components: {
			...(skills > 0 ? { skills } : {}),
			...(commands > 0 ? { commands } : {}),
			...(agents > 0 ? { agents } : {}),
			...(hooks > 0 ? { hooks } : {}),
			...(mcpServers > 0 ? { mcpServers } : {}),
		},
	};
}

function parseMarketplacePlugin(raw: unknown, index: number): MarketplacePluginRecord {
	if (!isObject(raw)) throw new Error(`marketplace plugin ${index} must be an object`);
	const name = assertSafeName(stringField(raw.name) ?? `plugin-${index + 1}`, "marketplace plugin");
	const description = stringField(raw.description) ?? "";
	const source = raw.source;
	if (source === undefined || source === null) throw new Error(`marketplace plugin "${name}" has no source`);
	return {
		name,
		title: stringField(raw.displayName) ?? stringField(raw.title) ?? name,
		description,
		...(stringField(raw.version) === undefined ? {} : { version: stringField(raw.version)! }),
		...(authorName(raw.author) === undefined ? {} : { author: authorName(raw.author)! }),
		...(stringField(raw.category) === undefined ? {} : { category: stringField(raw.category)! }),
		tags: [...new Set([...stringList(raw.tags), ...stringList(raw.keywords)])],
		source,
	};
}

type FetchedMarketplace = {
	readonly name: string;
	readonly base: string;
	readonly kind: "local" | "url";
	readonly plugins: readonly MarketplacePluginRecord[];
};

async function readMarketplaceSource(url: string): Promise<FetchedMarketplace> {
	if (/^https?:\/\//i.test(url)) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 15_000);
		timer.unref();
		try {
			const response = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
			if (!response.ok) throw new Error(`marketplace answered HTTP ${response.status}`);
			const raw = (await response.json()) as ClaudeMarketplaceRaw;
			const plugins = parseMarketplacePlugins(raw);
			return { name: stringField(raw.name) ?? new URL(url).hostname, base: url, kind: "url", plugins };
		} finally {
			clearTimeout(timer);
		}
	}
	const resolved = resolve(url);
	const info = await stat(resolved);
	const manifestPath = info.isDirectory() ? join(resolved, CLAUDE_MARKETPLACE_MANIFEST) : resolved;
	const raw = JSON.parse(await readFile(manifestPath, "utf8")) as ClaudeMarketplaceRaw;
	const plugins = parseMarketplacePlugins(raw);
	return {
		name: stringField(raw.name) ?? basename(info.isDirectory() ? resolved : dirname(manifestPath)),
		base: info.isDirectory() ? resolved : dirname(manifestPath),
		kind: "local",
		plugins,
	};
}

function parseMarketplacePlugins(raw: ClaudeMarketplaceRaw): MarketplacePluginRecord[] {
	if (!Array.isArray(raw.plugins) || raw.plugins.length === 0) throw new Error("marketplace has no plugins list");
	return raw.plugins.map((entry, index) => parseMarketplacePlugin(entry, index));
}

async function copyFolder(source: string, destination: string): Promise<void> {
	await rm(destination, { recursive: true, force: true });
	await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
	await cp(source, destination, {
		recursive: true,
		force: true,
		errorOnExist: false,
		filter: (path) => {
			const base = basename(path);
			return base !== ".git" && base !== "node_modules";
		},
	});
}

async function cloneClaudeGit(git: string, ref: string, destination: string): Promise<void> {
	if (git.trim() === "" || git.startsWith("-")) throw new Error(`invalid git source: ${git}`);
	if (ref.trim() === "" || ref.startsWith("-")) throw new Error(`invalid git ref: ${ref}`);
	const parent = dirname(destination);
	await mkdir(parent, { recursive: true, mode: 0o700 });
	const temp = `${destination}.clone-${process.pid}-${Date.now()}`;
	await rm(temp, { recursive: true, force: true });
	try {
		try {
			await execFileAsync("git", ["clone", "--depth", "1", "--branch", ref, git, temp], {
				timeout: 120_000,
				maxBuffer: 8 * 1024 * 1024,
			});
		} catch {
			// Commit SHAs and unusual refs need a checkout after fetching; retry without --branch.
			await rm(temp, { recursive: true, force: true });
			await execFileAsync("git", ["clone", "--no-checkout", git, temp], {
				timeout: 120_000,
				maxBuffer: 8 * 1024 * 1024,
			});
			await execFileAsync("git", ["-C", temp, "checkout", ref], {
				timeout: 120_000,
				maxBuffer: 8 * 1024 * 1024,
			});
		}
		await rm(destination, { recursive: true, force: true });
		await rename(temp, destination);
	} catch (error) {
		await rm(temp, { recursive: true, force: true });
		throw new Error(`Claude plugin clone failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}

type ExtensionStateFile = {
	readonly version: 1;
	readonly claudePlugins: Readonly<Record<string, ClaudePluginRecord>>;
	readonly marketplaces: readonly MarketplaceSource[];
};

const EMPTY_EXTENSION_STATE: ExtensionStateFile = { version: 1, claudePlugins: {}, marketplaces: [] };

function validClaudeRecord(value: unknown): value is ClaudePluginRecord {
	if (!isObject(value)) return false;
	if (typeof value.name !== "string" || typeof value.title !== "string" || typeof value.description !== "string")
		return false;
	if (typeof value.enabled !== "boolean" || typeof value.installedAt !== "string") return false;
	const source = value.source;
	if (!isObject(source)) return false;
	if (source.kind === "claude-local") return typeof source.path === "string";
	if (source.kind === "claude-git") return typeof source.git === "string" && typeof source.ref === "string";
	return false;
}

function validMarketplaceSource(value: unknown): value is MarketplaceSource {
	return (
		isObject(value) &&
		typeof value.id === "string" &&
		typeof value.name === "string" &&
		typeof value.url === "string" &&
		typeof value.addedAt === "string"
	);
}

function parseExtensionState(raw: unknown): ExtensionStateFile {
	if (!isObject(raw)) throw new Error("extensions.json must be a JSON object");
	if (raw.version !== undefined && raw.version !== 1)
		throw new Error(`unsupported extensions.json version: ${String(raw.version)}`);
	const pluginsRaw = isObject(raw.claudePlugins) ? raw.claudePlugins : {};
	const claudePlugins: Record<string, ClaudePluginRecord> = {};
	for (const [name, value] of Object.entries(pluginsRaw)) {
		if (!validClaudeRecord(value)) throw new Error(`extensions.json: invalid Claude plugin record "${name}"`);
		claudePlugins[name] = value;
	}
	const marketplacesRaw = Array.isArray(raw.marketplaces) ? raw.marketplaces : [];
	const marketplaces = marketplacesRaw.map((value, index) => {
		if (!validMarketplaceSource(value)) throw new Error(`extensions.json: invalid marketplace source at ${index}`);
		return value;
	});
	return { version: 1, claudePlugins, marketplaces };
}

export class ExtensionStore {
	readonly #configPath: string;
	readonly #dataDir: string;
	#state: ExtensionStateFile;
	#queue: Promise<void> = Promise.resolve();

	private constructor(configPath: string, dataDir: string, state: ExtensionStateFile) {
		this.#configPath = configPath;
		this.#dataDir = dataDir;
		this.#state = state;
	}

	static async load(configDir: string, dataDir: string): Promise<ExtensionStore> {
		const path = join(configDir, "extensions.json");
		let raw: unknown = EMPTY_EXTENSION_STATE;
		try {
			raw = JSON.parse(await readFile(path, "utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		return new ExtensionStore(path, resolve(dataDir), parseExtensionState(raw));
	}

	claudeFolder(name: string): string {
		return join(this.#dataDir, "extensions", "claude", assertSafeName(name, "Claude plugin"));
	}

	claudePlugins(): readonly ClaudePluginRecord[] {
		return Object.values(this.#state.claudePlugins).sort((a, b) => a.name.localeCompare(b.name));
	}

	claudePlugin(name: string): ClaudePluginRecord | undefined {
		return this.#state.claudePlugins[name];
	}

	marketplaces(): readonly MarketplaceSource[] {
		return [...this.#state.marketplaces].sort((a, b) => a.name.localeCompare(b.name));
	}

	async setClaudeEnabled(name: string, enabled: boolean): Promise<ClaudePluginRecord> {
		const current = this.#state.claudePlugins[name];
		if (current === undefined) throw new Error(`Claude plugin "${name}" is not installed`);
		if (current.enabled === enabled) return current;
		const next: ClaudePluginRecord = { ...current, enabled };
		await this.#write({
			version: 1,
			claudePlugins: { ...this.#state.claudePlugins, [name]: next },
			marketplaces: this.#state.marketplaces,
		});
		return next;
	}

	async installClaude(
		source: ClaudePluginSource,
		options: {
			readonly enabled?: boolean;
			readonly marketplace?: { readonly id: string; readonly name: string };
		} = {},
	): Promise<ClaudePluginRecord> {
		const destination =
			source.kind === "claude-git" ? this.claudeFolder(basename(source.git.replace(/\.git$/, ""))) : undefined;
		let staging: string;
		let sourceForInspect: string;
		if (source.kind === "claude-local") {
			sourceForInspect = resolve(source.path);
			if (!(await exists(sourceForInspect)))
				throw new Error(`Claude plugin folder does not exist: ${sourceForInspect}`);
			const inspected = await inspectClaudePlugin(sourceForInspect);
			assertSafeName(inspected.manifest.name, "Claude plugin");
			if (this.#state.claudePlugins[inspected.manifest.name] !== undefined) {
				throw new Error(`extension "${inspected.manifest.name}" is already installed`);
			}
			staging = this.claudeFolder(inspected.manifest.name);
			await copyFolder(sourceForInspect, staging);
			const finalInfo = await inspectClaudePlugin(staging);
			return await this.#recordClaude(source, finalInfo, options);
		}
		const cloneTarget = destination!;
		await cloneClaudeGit(source.git, source.ref, cloneTarget);
		const inspected = await inspectClaudePlugin(cloneTarget);
		if (this.#state.claudePlugins[inspected.manifest.name] !== undefined) {
			await rm(cloneTarget, { recursive: true, force: true });
			throw new Error(`extension "${inspected.manifest.name}" is already installed`);
		}
		const finalFolder = this.claudeFolder(inspected.manifest.name);
		if (finalFolder !== cloneTarget) {
			await rm(finalFolder, { recursive: true, force: true });
			await mkdir(dirname(finalFolder), { recursive: true, mode: 0o700 });
			await rename(cloneTarget, finalFolder);
		}
		const finalInfo = await inspectClaudePlugin(finalFolder);
		return await this.#recordClaude(source, finalInfo, options);
	}

	async #recordClaude(
		source: ClaudePluginSource,
		info: ClaudePluginInfo,
		options: { readonly enabled?: boolean; readonly marketplace?: { readonly id: string; readonly name: string } },
	): Promise<ClaudePluginRecord> {
		const record: ClaudePluginRecord = {
			name: info.manifest.name,
			title: info.manifest.title,
			description: info.manifest.description,
			...(info.manifest.version === undefined ? {} : { version: info.manifest.version }),
			...(info.manifest.author === undefined ? {} : { author: info.manifest.author }),
			...(info.manifest.category === undefined ? {} : { category: info.manifest.category }),
			tags: info.manifest.tags,
			source,
			...(options.marketplace === undefined ? {} : { marketplace: options.marketplace }),
			installedAt: new Date().toISOString(),
			enabled: options.enabled ?? true,
			components: info.components,
		};
		await this.#write({
			version: 1,
			claudePlugins: { ...this.#state.claudePlugins, [record.name]: record },
			marketplaces: this.#state.marketplaces,
		});
		return record;
	}

	async updateClaude(name: string): Promise<ClaudePluginRecord> {
		const current = this.#state.claudePlugins[name];
		if (current === undefined) throw new Error(`Claude plugin "${name}" is not installed`);
		const folder = this.claudeFolder(name);
		const backup = `${folder}.backup-${Date.now()}`;
		const hadFolder = await exists(folder);
		if (hadFolder) await rename(folder, backup);
		try {
			let sourceFolder: string;
			if (current.source.kind === "claude-git") {
				await cloneClaudeGit(current.source.git, current.source.ref, folder);
				sourceFolder = folder;
			} else {
				await copyFolder(resolve(current.source.path), folder);
				sourceFolder = folder;
			}
			const info = await inspectClaudePlugin(sourceFolder);
			if (info.manifest.name !== name)
				throw new Error(`updated plugin name changed from ${name} to ${info.manifest.name}`);
			const updated: ClaudePluginRecord = {
				name: current.name,
				title: info.manifest.title,
				description: info.manifest.description,
				...(info.manifest.version === undefined ? {} : { version: info.manifest.version }),
				...(info.manifest.author === undefined ? {} : { author: info.manifest.author }),
				...(info.manifest.category === undefined ? {} : { category: info.manifest.category }),
				tags: info.manifest.tags,
				source: current.source,
				...(current.marketplace === undefined ? {} : { marketplace: current.marketplace }),
				installedAt: current.installedAt,
				updatedAt: new Date().toISOString(),
				enabled: current.enabled,
				components: info.components,
			};
			await this.#write({
				version: 1,
				claudePlugins: { ...this.#state.claudePlugins, [name]: updated },
				marketplaces: this.#state.marketplaces,
			});
			if (hadFolder) await rm(backup, { recursive: true, force: true });
			return updated;
		} catch (error) {
			await rm(folder, { recursive: true, force: true });
			if (hadFolder) await rename(backup, folder);
			throw error;
		}
	}

	async removeClaude(name: string): Promise<void> {
		const current = this.#state.claudePlugins[name];
		if (current === undefined) throw new Error(`Claude plugin "${name}" is not installed`);
		await rm(this.claudeFolder(name), { recursive: true, force: true });
		const next = { ...this.#state.claudePlugins };
		delete next[name];
		await this.#write({ version: 1, claudePlugins: next, marketplaces: this.#state.marketplaces });
	}

	async addMarketplace(url: string, name?: string): Promise<MarketplaceSource> {
		const trimmed = url.trim();
		if (trimmed === "") throw new Error("marketplace source needs a URL or folder");
		const fetched = await readMarketplaceSource(trimmed);
		const displayName = name?.trim() || fetched.name;
		const idBase =
			sanitizeName(displayName) || `marketplace-${createHash("sha256").update(trimmed).digest("hex").slice(0, 10)}`;
		const existing = this.#state.marketplaces.find((entry) => entry.url === trimmed || entry.id === idBase);
		if (existing !== undefined) return existing;
		let id = idBase;
		for (let suffix = 2; this.#state.marketplaces.some((entry) => entry.id === id); suffix += 1)
			id = `${idBase}-${suffix}`;
		const source: MarketplaceSource = { id, name: displayName, url: trimmed, addedAt: new Date().toISOString() };
		await this.#write({
			version: 1,
			claudePlugins: this.#state.claudePlugins,
			marketplaces: [...this.#state.marketplaces, source],
		});
		return source;
	}

	async removeMarketplace(id: string): Promise<void> {
		if (!this.#state.marketplaces.some((entry) => entry.id === id))
			throw new Error(`marketplace "${id}" is not configured`);
		await this.#write({
			version: 1,
			claudePlugins: this.#state.claudePlugins,
			marketplaces: this.#state.marketplaces.filter((entry) => entry.id !== id),
		});
	}

	async marketplaceList(): Promise<MarketplaceList> {
		const entries: MarketplaceEntry[] = [];
		const errors: { marketplaceId: string; error: string }[] = [];
		const seen = new Set<string>();
		for (const source of this.marketplaces()) {
			let fetched: FetchedMarketplace;
			try {
				fetched = await readMarketplaceSource(source.url);
			} catch (error) {
				errors.push({ marketplaceId: source.id, error: error instanceof Error ? error.message : String(error) });
				continue;
			}
			for (const plugin of fetched.plugins) {
				const id = `${source.id}:${plugin.name}`;
				if (seen.has(id)) continue;
				seen.add(id);
				const installed = this.#state.claudePlugins[plugin.name];
				entries.push({
					id,
					name: plugin.name,
					title: plugin.title,
					description: plugin.description,
					...(plugin.version === undefined ? {} : { version: plugin.version }),
					...(plugin.author === undefined ? {} : { author: plugin.author }),
					...(plugin.category === undefined ? {} : { category: plugin.category }),
					tags: plugin.tags,
					marketplaceId: source.id,
					marketplaceName: source.name,
					source: resolveMarketplaceEntrySource(fetched, plugin.source),
					installed: installed !== undefined,
					...(installed?.version === undefined ? {} : { installedVersion: installed.version }),
					...(installed === undefined ? {} : { enabled: installed.enabled }),
				});
			}
		}
		return { entries, sources: this.marketplaces(), errors };
	}

	async resolveMarketplaceEntry(
		marketplaceId: string,
		pluginName: string,
	): Promise<{
		readonly entry: MarketplaceEntry;
		readonly source: ClaudePluginSource;
		readonly marketplaceName: string;
	}> {
		const source = this.#state.marketplaces.find((entry) => entry.id === marketplaceId);
		if (source === undefined) throw new Error(`marketplace "${marketplaceId}" is not configured`);
		const fetched = await readMarketplaceSource(source.url);
		const plugin = fetched.plugins.find((entry) => entry.name === pluginName);
		if (plugin === undefined) throw new Error(`marketplace "${source.name}" has no plugin "${pluginName}"`);
		const resolved = resolveMarketplaceEntrySource(fetched, plugin.source);
		if (typeof resolved === "string") throw new Error(`marketplace plugin "${pluginName}" has an unsupported source`);
		return {
			entry: {
				id: `${source.id}:${plugin.name}`,
				name: plugin.name,
				title: plugin.title,
				description: plugin.description,
				...(plugin.version === undefined ? {} : { version: plugin.version }),
				...(plugin.author === undefined ? {} : { author: plugin.author }),
				...(plugin.category === undefined ? {} : { category: plugin.category }),
				tags: plugin.tags,
				marketplaceId: source.id,
				marketplaceName: source.name,
				source: resolved,
				installed: this.#state.claudePlugins[plugin.name] !== undefined,
			},
			source: resolved,
			marketplaceName: source.name,
		};
	}

	async #write(next: ExtensionStateFile): Promise<void> {
		this.#state = next;
		const save = async (): Promise<void> => {
			await mkdir(dirname(this.#configPath), { recursive: true, mode: 0o700 });
			const temp = `${this.#configPath}.${process.pid}.tmp`;
			await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
			await rename(temp, this.#configPath);
		};
		const write = this.#queue.then(save, save);
		this.#queue = write.then(
			() => undefined,
			() => undefined,
		);
		await write;
	}
}

function resolveMarketplaceEntrySource(fetched: FetchedMarketplace, raw: unknown): ClaudePluginSource | string {
	if (typeof raw === "string") {
		if (isAbsolute(raw)) return { kind: "claude-local", path: raw };
		if (/^https?:\/\//i.test(raw) || /^git@/i.test(raw) || raw.endsWith(".git")) {
			return { kind: "claude-git", git: raw, ref: "main" };
		}
		if (fetched.kind === "local") return { kind: "claude-local", path: resolve(fetched.base, raw) };
		try {
			const url = new URL(raw, fetched.base).toString();
			return { kind: "claude-git", git: url, ref: "main" };
		} catch {
			return raw;
		}
	}
	if (!isObject(raw)) return String(raw);
	const kind = stringField(raw.source) ?? stringField(raw.kind);
	if (kind === "github") {
		const repo = stringField(raw.repo) ?? stringField(raw.repository);
		if (repo === undefined) return "marketplace github source needs repo";
		return { kind: "claude-git", git: `https://github.com/${repo}.git`, ref: stringField(raw.ref) ?? "main" };
	}
	if (kind === "git" || kind === "url") {
		const git = stringField(raw.url) ?? stringField(raw.git);
		if (git === undefined) return "marketplace git source needs url";
		if (!/^https?:\/\//i.test(git) && !/^git@/i.test(git) && !git.endsWith(".git")) {
			return "marketplace git source needs a git URL";
		}
		return { kind: "claude-git", git, ref: stringField(raw.ref) ?? "main" };
	}
	if (kind === "local" || kind === "path") {
		const path = stringField(raw.path);
		if (path === undefined) return "marketplace local source needs path";
		return {
			kind: "claude-local",
			path: isAbsolute(path) ? path : fetched.kind === "local" ? resolve(fetched.base, path) : path,
		};
	}
	return `unsupported marketplace source: ${kind ?? JSON.stringify(raw)}`;
}

export type ExtensionCatalogInput = {
	readonly loaded: readonly string[];
	readonly excluded: readonly { readonly name: string; readonly reason: string }[];
	readonly switches: {
		readonly off: readonly string[];
		readonly on: readonly string[];
		readonly required: readonly string[];
		readonly policy: { readonly deny: readonly string[]; readonly required: readonly string[] };
	};
	readonly sources: Readonly<Record<string, { readonly source: PluginSource }>>;
	readonly claudePlugins: readonly ClaudePluginRecord[];
};

function sourceInfoFromPlugin(source: PluginSource): ExtensionSourceInfo {
	return source.kind === "git"
		? { kind: "git", git: source.git, ref: source.ref }
		: { kind: "npm", npm: source.npm, version: source.version };
}

function categoryOf(value: string | undefined): ExtensionCategory {
	if (
		value === "Workspace" ||
		value === "Communication" ||
		value === "Automation" ||
		value === "Platform" ||
		value === "Development" ||
		value === "Productivity" ||
		value === "Community"
	) {
		return value;
	}
	return "Community";
}

/** Merge built-in, installed platform plugins and Claude plugins into the owner-facing extension catalogue. */
export function buildExtensionCatalog(input: ExtensionCatalogInput): ExtensionEntry[] {
	const loaded = new Set(input.loaded);
	const off = new Set(input.switches.off);
	const denied = new Set(input.switches.policy.deny);
	const required = new Set(input.switches.required);
	const names = new Set<string>([
		...input.loaded,
		...input.excluded.map((entry) => entry.name),
		...Object.keys(input.sources),
	]);
	const extensions: ExtensionEntry[] = [];
	for (const name of [...names].sort()) {
		const builtin = BUILTIN_EXTENSION_CATALOG[name];
		if (builtin?.hidden === true) continue;
		const sourceRecord = input.sources[name];
		const isBuiltin = builtin !== undefined && sourceRecord === undefined;
		const source: ExtensionSourceInfo = sourceRecord
			? sourceInfoFromPlugin(sourceRecord.source)
			: builtin !== undefined
				? { kind: "builtin" }
				: { kind: "link", folder: name };
		const enabled = loaded.has(name) || (!off.has(name) && !denied.has(name));
		extensions.push({
			name,
			title: builtin?.title ?? name,
			description:
				builtin?.description ??
				(sourceRecord ? `Installed from ${sourceRecord.source.kind}.` : "Installed extension."),
			category: builtin?.category ?? "Community",
			tags: builtin?.tags ?? [],
			kind: isBuiltin ? "builtin" : "community",
			source,
			installed: true,
			enabled,
			loaded: loaded.has(name),
			required: required.has(name),
			builtIn: isBuiltin,
			components: {},
		});
	}
	for (const record of input.claudePlugins) {
		if (names.has(record.name)) continue;
		extensions.push({
			name: record.name,
			title: record.title,
			description: record.description,
			...(record.version === undefined ? {} : { version: record.version }),
			...(record.author === undefined ? {} : { author: record.author }),
			category: categoryOf(record.category),
			tags: record.tags,
			kind: "claude",
			source:
				record.source.kind === "claude-git"
					? { kind: "claude-git", git: record.source.git, ref: record.source.ref }
					: { kind: "claude-local", path: record.source.path },
			installed: true,
			enabled: record.enabled,
			loaded: record.enabled,
			required: false,
			builtIn: false,
			components: record.components,
		});
	}
	return extensions;
}

/** Marketplace view of the built-in extensions plus entries from every configured Claude marketplace. */
export function builtinMarketplaceEntries(extensions: readonly ExtensionEntry[]): MarketplaceEntry[] {
	return extensions
		.filter((extension) => extension.builtIn)
		.map((extension) => ({
			id: `builtin:${extension.name}`,
			name: extension.name,
			title: extension.title,
			description: extension.description,
			...(extension.version === undefined ? {} : { version: extension.version }),
			...(extension.author === undefined ? {} : { author: extension.author }),
			category: extension.category,
			tags: extension.tags,
			marketplaceId: "builtin",
			marketplaceName: "Built in",
			source: extension.source,
			installed: true,
			installedVersion: extension.version,
			enabled: extension.enabled,
		}));
}
