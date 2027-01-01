// The A-Coder platform server: a wrapper around Chord's app kit that fixes our names, principals, data directory,
// built-in plugin root and session worker kind, plus a local control socket for the CLI (`status`, `apply`,
// `stop`). The server binds loopback only; remote reach (Tailscale, Cloudflare Tunnel) is layered in front later.

import { readFileSync, unlinkSync } from "node:fs";
import {
	appendFile,
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type App, type AppError, type AppliedChanges, startServer } from "@earendil-works/chord/app";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { PluginSource } from "@earendil-works/chord/plugins";
import { ReachHost, Session, SessionConversation, setSessionAdmin, setSessionDelivery } from "./api/v1.ts";
import { API, KINDS } from "./config.ts";
import {
	type ControlRequest,
	type ControlResponse,
	type ControlServer,
	controlRequest,
	controlSocketPath,
	serverInfoPath,
	startControlServer,
} from "./control.ts";
import { CronScheduler } from "./cron-scheduler.ts";
import { buildExtensionCatalog, builtinMarketplaceEntries, ExtensionStore } from "./extensions.ts";
import { checkPluginUpdates } from "./plugin-updates.ts";
import { PluginSwitches } from "./plugins.ts";
import type { PlatformPrincipal } from "./principals.ts";
import { type ReachManager, ReachManager as ReachManagerImpl } from "./reach/manager.ts";
import type { ReachId, ReachProvider, ReachRuntime } from "./reach/types.ts";
import { backupCurrent, latestBackup, PluginLock } from "./sources.ts";
import { WebFacetPublisher } from "./web-facets.ts";

export * from "./api/v1.ts";
export { API, KINDS } from "./config.ts";
export type { ControlRequest, ControlResponse } from "./control.ts";
export { controlRequest, controlSocketPath, serverInfoPath } from "./control.ts";
export * from "./extensions.ts";
export * from "./plugin-trust.ts";
export {
	checkPluginUpdates,
	compareVersions,
	type PluginUpdateEntry,
	type PluginUpdateOptions,
	type PluginUpdateReport,
} from "./plugin-updates.ts";
export {
	CORE_REQUIRED_PLUGINS,
	loadPluginPolicy,
	PluginConfigError,
	type PluginPolicy,
	PluginSwitches,
} from "./plugins.ts";
export type { PlatformPrincipal } from "./principals.ts";
export * from "./reach/index.ts";
export {
	type BackupMeta,
	PluginLock,
	pluginBackupRoot,
	type SourcePrevious,
	type SourceRecord,
} from "./sources.ts";
export * from "./web-facets.ts";

/** The default data directory (`~/.local/share/a-coder`), overridden by `ACODER_DATA_DIR`. */
export function defaultDataDir(): string {
	return process.env.ACODER_DATA_DIR ?? join(homedir(), ".local", "share", "a-coder");
}

/** The config directory (`~/.config/a-coder`), for settings and device policy. */
export function defaultConfigDir(): string {
	return process.env.ACODER_CONFIG_DIR ?? join(homedir(), ".config", "a-coder");
}

/** Where the server listens and how to reach it. Written to `<dataDir>/server.json` only while running. */
export type ServerInfo = {
	readonly pid: number;
	readonly url: string;
	readonly port: number;
	readonly host: string;
	readonly dataDir: string;
	readonly root: string;
	readonly socketPath: string;
	readonly infoPath: string;
	readonly ownerTokenFile: string;
	readonly startedAt: string;
};

/** What the last apply/switch rollout did, persisted in `<dataDir>/server/last-apply.json`. */
export type ApplyRecord = {
	readonly seq: number;
	readonly at: string;
	readonly trigger: string;
	readonly steps: readonly {
		readonly name: string;
		readonly hosts: readonly {
			readonly kind: string;
			readonly host: string;
			readonly failed?: readonly string[];
			readonly error?: string;
		}[];
	}[];
	readonly stopped?: { readonly step: string; readonly error: string };
	readonly restartNeeded: readonly string[];
	readonly switches: ReturnType<PluginSwitches["status"]>;
};

/** Options for the coding-agent session worker (wrapping today's AgentSession over a JSONL file). */
export type SessionWorkerOptions = {
	/** Working directory the AgentSession runs in; default the server process's cwd. */
	readonly cwd?: string;
	/** Global agent directory (auth/models/settings/resources); default the coding-agent default. */
	readonly agentDir?: string;
	/** Use the deterministic faux provider (tests/dev without network or model credentials). */
	readonly faux?: boolean;
	/** Use the Durable harness (mid-turn kill/resume storage) instead of the wrapped AgentSession. */
	readonly durable?: boolean;
	/** Test hook: the first durable faux turn whose prompt starts with "hang" never answers until aborted. */
	readonly fauxHang?: boolean;
	/** Resume durable sessions whose last legacy entry is a user message when the server starts. */
	readonly autoResume?: boolean;
	/** Model pin for durable sessions; defaults to the agent settings default or the only available model. */
	readonly model?: { readonly provider: string; readonly id: string };
	/** Durable harness compaction policy (serializable subset of Durable's CompactionSettings). */
	readonly compaction?: {
		readonly enabled?: boolean;
		readonly reserveTokens?: number;
		readonly keepRecentTokens?: number;
		readonly backgroundTokens?: number;
	};
	/**
	 * MCP servers the durable harness installs as tools, as serializable JSON in the coding-agent `McpServerConfig`
	 * shape (`{ name, transport, commandOrUrl, ... }`). The worker validates each entry before installing it.
	 */
	readonly mcpServers?: readonly JsonValue[];
	/**
	 * Install durable code mode beside the coding (and MCP) tools, so the model can write one script that calls them.
	 * Opt-in: omitted or `false` installs nothing.
	 */
	readonly codemode?: boolean;
};

export type PlatformOptions = {
	/** Data directory; default `ACODER_DATA_DIR` or `~/.local/share/a-coder`. */
	readonly dataDir?: string;
	/** Config directory; default `ACODER_CONFIG_DIR` or `~/.config/a-coder`. */
	readonly configDir?: string;
	/** Built-in plugins root (a folder whose children are plugin folders). */
	readonly root?: string;
	/** Loopback host; default `127.0.0.1`. */
	readonly host?: string;
	/** Loopback port; 0 picks a free port. */
	readonly port?: number;
	/** Whether to open the local control socket (default true). */
	readonly control?: boolean;
	/** Reach providers; `false` disables them (tests that do not probe installed CLIs). */
	readonly reach?: false | { readonly runtime?: ReachRuntime; readonly providers?: readonly ReachProvider[] };
	/** Options for the session worker's coding-agent AgentSession. */
	readonly session?: SessionWorkerOptions;
	/** Cron job scheduler options; `false` turns it off. */
	readonly cron?: false | { readonly tickMs?: number };
	/** Plugin update checks: npm registry override and request timeout. */
	readonly updateCheck?: { readonly registry?: string; readonly timeoutMs?: number };
	readonly onError?: (error: AppError) => void;
};

/** A running platform server plus its local control channel. */
export interface PlatformServer {
	readonly app: App<PlatformPrincipal>;
	readonly info: ServerInfo;
	/** The Tailscale / Cloudflare / local reach providers, when enabled. */
	readonly reach: ReachManager | undefined;
	/** Live plugin switches and the policy read from the config directory. */
	readonly pluginSwitches: PluginSwitches;
	/** The plugin source lock: which repository or package each install directory came from. */
	readonly pluginLock: PluginLock;
	/** The most recent apply record, if any. */
	readonly lastApply: ApplyRecord | undefined;
	/** Closes the control socket and the app; idempotent. */
	close(): Promise<void>;
	/** Resolves after `close()` finished (whether called directly or through a `stop` control request). */
	readonly closed: Promise<void>;
}

/**
 * The built-in plugin root shipped beside this module (`plugins/`).
 *
 * In a `bun build --compile` binary this module lives at a virtual `/$bunfs/...`
 * URL, so `../plugins` resolves to a path that does not exist on disk. The
 * archive ships `plugins/` next to the executable instead (`copy-binary-assets`),
 * so fall back to the real executable's directory there.
 */
/**
 * Whether this module runs inside a compiled binary (Bun `--compile` keeps its modules at a virtual `/$bunfs/`
 * URL with no file on disk): the worker's entry is then no file to fork, and a worker is this executable re-run instead.
 */
export function embeddedRuntime(): boolean {
	return fileURLToPath(import.meta.url).includes("/$bunfs/");
}

function builtInRoot(): string {
	const besideModule = fileURLToPath(new URL("../plugins", import.meta.url));
	if (!embeddedRuntime()) {
		return besideModule;
	}
	return join(dirname(process.execPath), "plugins");
}

/** The worker entry beside this module: `.ts` in source (bundled by Chord for the worker base), `.js` in `dist`. */
function workerEntry(): { readonly entry: string; readonly execArgv: readonly string[] } {
	const source = import.meta.url.endsWith(".ts");
	return source
		? { entry: fileURLToPath(new URL("./worker.ts", import.meta.url)), execArgv: [] }
		: { entry: fileURLToPath(new URL("./worker.js", import.meta.url)), execArgv: [] };
}

/** Summarizes the plugin system's watchable state without leaking class instances through JSON. */
async function pluginSummary(
	app: App<PlatformPrincipal>,
	switches: PluginSwitches,
	lock: PluginLock,
	userRoot: string,
): Promise<Record<string, unknown>> {
	const state = app.plugins.state.value;
	const discovery = app.plugins.component.discovery;
	const names = discovery.plugins.map((plugin) => plugin.name).sort();
	const excluded = discovery.excluded
		.map((entry) => ({ name: entry.plugin.name, reason: entry.reason }))
		.sort((a, b) => a.name.localeCompare(b.name));
	return {
		loaded: names,
		excluded,
		dirty: [...state.dirty].sort(),
		base: [...state.base],
		set: state.set,
		install: [...state.install],
		switches: switches.status(),
		sources: lock.status(),
		drift: await sourceDrift(lock, userRoot),
	};
}

function summarizeChanges(changes: AppliedChanges): Record<string, unknown> {
	return {
		steps: changes.steps.map((step) => ({
			name: step.name,
			hosts: step.hosts.map((item) =>
				item.kind === "reloaded"
					? { kind: item.kind, host: item.host, failed: item.report.failed.map((failure) => String(failure)) }
					: item.kind === "failed"
						? { kind: item.kind, host: item.host, error: errorText(item.error) }
						: { kind: item.kind, host: item.host },
			),
		})),
		stopped:
			changes.stopped === undefined
				? undefined
				: { step: changes.stopped.step, error: errorText(changes.stopped.error) },
		restartNeeded: [...changes.restartNeeded],
	};
}

function simplePluginName(value: unknown): string {
	if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(value) || value.includes("..")) {
		throw new Error("plugin name must be a single lower-case folder name");
	}
	return value;
}

function installSource(value: unknown): PluginSource {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("plugin install needs a source");
	}
	const source = value as Record<string, unknown>;
	if (source.kind === "git" && typeof source.git === "string" && typeof source.ref === "string") {
		return { kind: "git", git: source.git, ref: source.ref };
	}
	if (source.kind === "npm" && typeof source.npm === "string" && typeof source.version === "string") {
		return { kind: "npm", npm: source.npm, version: source.version };
	}
	throw new Error('plugin install source must be {kind:"git", git, ref} or {kind:"npm", npm, version}');
}

/** The install directory a source installs to (Chord's naming: the git repository's basename, or the npm package). */
function installNameOf(source: PluginSource): string {
	if (source.kind === "git") {
		const name = basename(source.git.replace(/\/+$/, "")).replace(/\.git$/, "");
		if (name === "" || name.startsWith(".") || name.startsWith("-")) {
			throw new Error(`plugin install: ${source.git} has no usable repository name`);
		}
		return name;
	}
	return source.npm;
}

const INSTALL_NAME = /^(@[a-z0-9-~][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** An install directory name as a request carries it: a folder name, or a scoped npm package (`@scope/name`). */
function installName(value: unknown): string {
	if (typeof value !== "string" || !INSTALL_NAME.test(value) || value.includes("..")) {
		throw new Error("plugin name must be a lower-case folder name or a scoped package");
	}
	return value;
}

async function isDirectory(path: string): Promise<boolean> {
	try {
		return (await lstat(path)).isDirectory();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

/**
 * Where the plugins root and the source lock disagree: a locked directory that is gone (`missing`) and a real
 * directory in the root the lock does not know (`untracked`). Folder links are the owner's own and never drift.
 */
async function sourceDrift(lock: PluginLock, userRoot: string): Promise<{ missing: string[]; untracked: string[] }> {
	const missing: string[] = [];
	for (const name of lock.names()) {
		try {
			await lstat(join(userRoot, name));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			missing.push(name);
		}
	}
	const tracked = new Set(lock.names());
	const untracked: string[] = [];
	let entries: string[];
	try {
		entries = await readdir(userRoot);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		entries = [];
	}
	for (const entry of entries) {
		if (entry.startsWith(".")) continue;
		if (entry.startsWith("@")) {
			// A scope folder holds install directories (@scope/name); check its children, never the scope itself.
			const scoped = await readdir(join(userRoot, entry)).catch(() => [] as string[]);
			for (const child of scoped) {
				const name = `${entry}/${child}`;
				if (!tracked.has(name) && (await isDirectory(join(userRoot, name)))) untracked.push(name);
			}
			continue;
		}
		if (!tracked.has(entry) && (await isDirectory(join(userRoot, entry)))) untracked.push(entry);
	}
	return { missing: missing.sort(), untracked: untracked.sort() };
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function applyRecordOf(seq: number, trigger: string, changes: AppliedChanges, switches: PluginSwitches): ApplyRecord {
	const summary = summarizeChanges(changes) as {
		readonly steps: ApplyRecord["steps"];
		readonly stopped?: ApplyRecord["stopped"];
		readonly restartNeeded: readonly string[];
	};
	return {
		seq,
		at: new Date().toISOString(),
		trigger,
		steps: summary.steps,
		...(summary.stopped === undefined ? {} : { stopped: summary.stopped }),
		restartNeeded: [...summary.restartNeeded],
		switches: switches.status(),
	};
}

async function writeApplyRecord(dataDir: string, record: ApplyRecord): Promise<void> {
	const dir = join(dataDir, "server");
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, "last-apply.json");
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}

/** Start-pass sweep: resume durable sessions whose legacy transcript ends with a user message (an interrupted turn). */
async function resumeInterruptedDurableSessions(
	app: App<PlatformPrincipal>,
	sessionsDir: string,
	context: Context,
	log: (message: string) => void,
): Promise<void> {
	let files: string[];
	try {
		files = await readdir(sessionsDir);
	} catch {
		return;
	}
	for (const file of files) {
		if (!file.endsWith(".jsonl")) continue;
		const id = basename(file, ".jsonl");
		try {
			const text = await readFile(join(sessionsDir, file), "utf8");
			const lines = text.split("\n").filter((line) => line.trim() !== "");
			if (lines.length === 0) continue;
			const last: unknown = JSON.parse(lines.at(-1)!);
			if (last === null || typeof last !== "object" || Array.isArray(last)) continue;
			const record = last as { readonly type?: unknown; readonly message?: { readonly role?: unknown } };
			if (record.type !== "message" || record.message?.role !== "user") continue;
			const conversation = await app.host.get(SessionConversation, { id }, context);
			const result = await conversation.resume({}, context);
			if (result.resumed) log(`resumed interrupted durable session ${id}`);
		} catch (error) {
			log(`durable session ${id} resume failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

/** Starts the platform server on loopback, opens the control socket and writes `server.json`. */
export async function startPlatform(
	options: PlatformOptions = {},
	context: Context = BACKGROUND_CONTEXT,
): Promise<PlatformServer> {
	const dataDir = resolve(options.dataDir ?? defaultDataDir());
	const configDir = resolve(options.configDir ?? defaultConfigDir());
	const root = resolve(options.root ?? builtInRoot());
	const switches = await PluginSwitches.load(configDir);
	const lock = await PluginLock.load(configDir);
	const extensionStore = await ExtensionStore.load(configDir, dataDir);
	const userRoot = join(dataDir, "plugins");
	const host = options.host ?? "127.0.0.1";
	const port = options.port ?? 0;
	const onError =
		options.onError ??
		((error: AppError) => {
			console.error("a-coder platform:", error.kind, "error" in error ? error.error : error);
		});
	const worker = workerEntry();
	const sessionOptions = options.session ?? {};
	const sessionsDir = join(dataDir, "sessions");
	const sessionPreparations = new Map<
		string,
		{
			readonly cwd?: string;
			readonly workspaceId?: string;
			readonly toolSwitches?: Readonly<Record<string, boolean>>;
			readonly durable?: boolean;
			readonly model?: { readonly provider: string; readonly id: string };
		}
	>();
	const app = await startServer<PlatformPrincipal>(
		{
			name: "a-coder",
			dataDir,
			root,
			listen: { host, port },
			api: API,
			kinds: KINDS,
			principal: {
				server: { kind: "server" },
				worker: (address) => ({ kind: "worker", session: address.key }),
				owner: { kind: "owner" },
			},
			workers: [
				{
					kind: Session,
					entry: worker.entry,
					...(embeddedRuntime() ? { embedded: true } : {}),
					execArgv: [...worker.execArgv],
					start: (address) => {
						const params = address.params;
						const routeId =
							params !== null &&
							typeof params === "object" &&
							!Array.isArray(params) &&
							typeof (params as { id?: unknown }).id === "string"
								? (params as { id: string }).id
								: address.key;
						const safe = encodeURIComponent(routeId).replace(/%/g, "_");
						const prepared = sessionPreparations.get(routeId);
						const durable = prepared?.durable ?? sessionOptions.durable;
						const model = prepared?.model ?? sessionOptions.model;
						return {
							session: address.key,
							sessionFile: join(sessionsDir, `${safe}.jsonl`),
							cwd: prepared?.cwd ?? sessionOptions.cwd ?? process.cwd(),
							...(sessionOptions.agentDir === undefined ? {} : { agentDir: sessionOptions.agentDir }),
							...(sessionOptions.faux === true ? { faux: true } : {}),
							...(durable === true ? { durable: true } : {}),
							...(sessionOptions.fauxHang === true ? { fauxHang: true } : {}),
							...(model === undefined ? {} : { model }),
							...(sessionOptions.compaction === undefined ? {} : { compaction: sessionOptions.compaction }),
							...(sessionOptions.mcpServers === undefined ? {} : { mcpServers: [...sessionOptions.mcpServers] }),
							...(sessionOptions.codemode === true ? { codemode: true } : {}),
							...(prepared?.toolSwitches === undefined ? {} : { toolSwitches: prepared.toolSwitches }),
							claudePluginPaths: extensionStore
								.claudePlugins()
								.filter((plugin) => plugin.enabled)
								.map((plugin) => extensionStore.claudeFolder(plugin.name)),
							platformDataDir: dataDir,
							...(prepared?.workspaceId === undefined ? {} : { workspaceId: prepared.workspaceId }),
						};
					},
					authorize: (principal) => principal.kind === "owner" || principal.kind === "server",
					idleMs: () => 60_000,
				},
			],
			pluginSelection: switches.select(),
			onError,
		},
		context,
	);
	setSessionDelivery({
		deliver: async (sessionId, text) => {
			const conversation = await app.host.get(SessionConversation, { id: sessionId }, context);
			try {
				const delivered = await conversation.deliver({ prompt: text, mode: "followUp" }, context);
				if (delivered.delivered) return "deliver";
				await conversation.turn({ prompt: text }, context);
				return "turn";
			} finally {
				conversation.release();
			}
		},
	});
	setSessionAdmin({
		prepareSession: (sessionId, prepared) => {
			sessionPreparations.set(sessionId, prepared);
		},
		deleteWorkerData: async (sessionId, ctx) => {
			sessionPreparations.delete(sessionId);
			const address = Session({ id: sessionId });
			const workers = app.workers.get("session");
			if (workers !== undefined) await workers.stop(address as Parameters<typeof workers.stop>[0], ctx as Context);
			await app.deleteData(address, ctx as Context);
		},
	});

	const webFacets = new WebFacetPublisher(dataDir);
	const publishWebFacets = async (ctx: Context) => {
		const scripts = await app.plugins.component.scripts("web", ctx);
		return await webFacets.publish(scripts);
	};
	try {
		const published = await publishWebFacets(context);
		for (const failure of published.failed) {
			console.error(`a-coder platform: web facet build failed for ${failure.plugin}: ${errorText(failure.error)}`);
		}
	} catch (error) {
		console.error(
			`a-coder platform: web facet publish failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (sessionOptions.autoResume === true) {
		void resumeInterruptedDurableSessions(app, sessionsDir, context, (message) => {
			console.error(`a-coder platform: ${message}`);
		}).catch((error) => {
			console.error("a-coder platform: durable session sweep failed:", error);
		});
	}

	const cron =
		options.cron === false
			? undefined
			: new CronScheduler({
					app,
					context,
					dataDir,
					sessionFile: (sessionId) =>
						join(sessionsDir, `${encodeURIComponent(sessionId).replace(/%/g, "_")}.jsonl`),
					...(options.cron?.tickMs === undefined ? {} : { tickMs: options.cron.tickMs }),
					onError: (message) => console.error(`a-coder platform: ${message}`),
				});
	cron?.start();

	const link = new URL(app.ownerLink());
	const portNumber = Number(link.port);
	const socketPath = controlSocketPath(dataDir);
	const info: ServerInfo = {
		pid: process.pid,
		url: link.origin,
		port: portNumber,
		host,
		dataDir,
		root,
		socketPath,
		infoPath: serverInfoPath(dataDir),
		ownerTokenFile: app.ownerTokenFile,
		startedAt: new Date().toISOString(),
	};
	await mkdir(dataDir, { recursive: true });
	await writeFile(info.infoPath, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
	// Remove server.json only when it still describes this process. A crash or a
	// kill that skips close() otherwise leaves a dead port in the file, and the
	// desktop app keeps polling it instead of reporting an offline server.
	const removeOwnServerInfo = async (): Promise<void> => {
		try {
			const raw: unknown = JSON.parse(await readFile(info.infoPath, "utf8"));
			if (raw !== null && typeof raw === "object" && (raw as { pid?: unknown }).pid === process.pid) {
				await rm(info.infoPath, { force: true });
			}
		} catch {
			// Missing, malformed or already replaced by another server: leave it alone.
		}
	};
	const removeOwnServerInfoSync = (): void => {
		try {
			const raw: unknown = JSON.parse(readFileSync(info.infoPath, "utf8"));
			if (raw !== null && typeof raw === "object" && (raw as { pid?: unknown }).pid === process.pid) {
				unlinkSync(info.infoPath);
			}
		} catch {
			// Best effort on process exit.
		}
	};
	process.once("exit", removeOwnServerInfoSync);
	const appendPlatformLog = async (line: string): Promise<void> => {
		try {
			await mkdir(join(dataDir, "logs"), { recursive: true, mode: 0o700 });
			await appendFile(join(dataDir, "logs", "platform.log"), `${new Date().toISOString()} ${line}\n`, {
				mode: 0o600,
			});
		} catch {
			// logging is best effort
		}
	};
	await appendPlatformLog(`server started ${info.url}`);

	let applySeq = 0;
	let lastApply: ApplyRecord | undefined;
	try {
		const raw: unknown = JSON.parse(await readFile(join(dataDir, "server", "last-apply.json"), "utf8"));
		if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
			const record = raw as Partial<ApplyRecord>;
			if (typeof record.seq === "number" && Number.isInteger(record.seq) && record.seq >= 0) applySeq = record.seq;
			if (record.seq !== undefined && record.trigger !== undefined && Array.isArray(record.steps)) {
				lastApply = record as ApplyRecord;
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			console.error("a-coder platform: ignoring unreadable last-apply.json:", error);
		}
	}

	let closed = false;
	let resolveClosed!: () => void;
	const closedPromise = new Promise<void>((resolvePromise) => {
		resolveClosed = resolvePromise;
	});
	let control: ControlServer | undefined;

	const reachOptions = options.reach === false ? false : options.reach;
	const reach =
		reachOptions === false
			? undefined
			: new ReachManagerImpl({
					localUrl: info.url,
					port: info.port,
					...(reachOptions?.runtime === undefined ? {} : { runtime: reachOptions.runtime }),
					...(reachOptions?.providers === undefined ? {} : { providers: reachOptions.providers }),
				});
	let reachRef: Awaited<ReturnType<typeof app.host.get<typeof ReachHost>>> | undefined;
	let unsubscribeReach: (() => void) | undefined;
	const bindReach = async (): Promise<void> => {
		if (reach === undefined) return;
		if (reachRef !== undefined) {
			reachRef.release();
			reachRef = undefined;
		}
		const ref = await app.host.get(ReachHost, {}, context);
		reachRef = ref;
		const hosts = await reach.allowedHosts();
		await ref.allow({ hosts }, context);
	};
	if (reach !== undefined) {
		await bindReach();
		unsubscribeReach = reach.onChange(() => {
			void bindHosts().catch((error: unknown) => console.error("a-coder reach update:", error));
		});
	}
	const bindHosts = async (): Promise<void> => {
		if (reachRef === undefined || reach === undefined) return;
		await reachRef.allow({ hosts: await reach.allowedHosts() }, context);
	};

	const runApply = async (trigger: string): Promise<ApplyRecord> => {
		await app.baseWatched;
		const steps = [
			app.plugins.component.step("server", app.host),
			...[...app.workers].map(([name, each]) => each.step(name)),
			{
				name: "web",
				kinds: ["web"],
				reload: async (_built: unknown, ctx: Context) => {
					const publication = await publishWebFacets(ctx);
					return {
						hosts: [
							{
								kind: "reloaded" as const,
								host: "web",
								report: { plugins: publication.plugins, failed: publication.failed, objects: [] },
							},
						],
					};
				},
			},
		];
		const changes: AppliedChanges = await app.plugins.component.apply(steps, context);
		const record = applyRecordOf(applySeq + 1, trigger, changes, switches);
		applySeq = record.seq;
		lastApply = record;
		await writeApplyRecord(dataDir, record);
		await appendPlatformLog(
			`apply #${record.seq} trigger=${trigger} steps=${record.steps.map((step) => step.name).join(",")}`,
		);
		if (reach !== undefined) await bindReach();
		return record;
	};

	const extensionList = async () => {
		const summary = (await pluginSummary(app, switches, lock, userRoot)) as unknown as {
			readonly loaded: readonly string[];
			readonly excluded: readonly { readonly name: string; readonly reason: string }[];
			readonly switches: ReturnType<PluginSwitches["status"]>;
			readonly sources: ReturnType<PluginLock["status"]>;
		};
		return buildExtensionCatalog({
			loaded: summary.loaded,
			excluded: summary.excluded,
			switches: summary.switches,
			sources: summary.sources,
			claudePlugins: extensionStore.claudePlugins(),
		});
	};

	const claudeSourceOf = (value: unknown): "claude-local" | "claude-git" | undefined => {
		if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
		const kind = (value as { readonly kind?: unknown }).kind;
		return kind === "claude-local" || kind === "claude-git" ? kind : undefined;
	};

	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		unsubscribeReach?.();
		await control?.close();
		if (process.platform !== "win32") await rm(socketPath, { force: true });
		await removeOwnServerInfo();
		await reach?.close();
		await cron?.stop();
		setSessionAdmin(undefined);
		setSessionDelivery(undefined);
		reachRef?.release();
		reachRef = undefined;
		await app.close(context);
		resolveClosed();
	};

	const dispatch = async (request: ControlRequest): Promise<ControlResponse> => {
		switch (request.command) {
			case "status":
			case "plugin list":
				return {
					ok: true,
					info,
					plugins: await pluginSummary(app, switches, lock, userRoot),
					...(lastApply === undefined ? {} : { lastApply }),
				};
			case "apply": {
				const record = await runApply("apply");
				return {
					ok: true,
					steps: record.steps,
					...(record.stopped === undefined ? {} : { stopped: record.stopped }),
					restartNeeded: record.restartNeeded,
					lastApply: record,
				};
			}
			case "plugin off":
			case "plugin on": {
				const name = simplePluginName(request.name);
				if (request.command === "plugin off") await switches.disable(name);
				else await switches.enable(name);
				const record = await runApply(request.command);
				return {
					ok: true,
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "plugin check": {
				if (typeof request.folder !== "string" || request.folder === "") {
					return { ok: false, error: "plugin check needs a folder" };
				}
				const dir = resolve(request.folder);
				try {
					const stat = await lstat(dir);
					if (!stat.isDirectory()) return { ok: false, error: `not a directory: ${dir}` };
					const manifestRaw: unknown = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
					if (manifestRaw === null || typeof manifestRaw !== "object" || Array.isArray(manifestRaw)) {
						return { ok: false, error: "package.json must be a JSON object" };
					}
					const manifest = manifestRaw as { readonly name?: unknown };
					if (typeof manifest.name !== "string" || manifest.name === "") {
						return { ok: false, error: "package.json needs a name" };
					}
					const facets: string[] = [];
					for (const [kind, file] of [
						["server", "server.ts"],
						["worker", "worker.ts"],
						["web", "web.tsx"],
					] as const) {
						try {
							await lstat(join(dir, file));
							facets.push(kind);
						} catch {
							// absent facet
						}
					}
					if (facets.length === 0)
						return { ok: false, error: "plugin has no facet (expected server.ts, worker.ts or web.tsx)" };
					return { ok: true, dir, name: basename(dir), facets };
				} catch (error) {
					return { ok: false, error: error instanceof Error ? error.message : String(error) };
				}
			}
			case "plugin link": {
				if (typeof request.folder !== "string" || request.folder === "") {
					return { ok: false, error: "plugin link needs a folder" };
				}
				const target = await realpath(resolve(request.folder));
				const info = await lstat(target);
				if (!info.isDirectory()) return { ok: false, error: `not a directory: ${target}` };
				const name = simplePluginName(request.name ?? basename(target));
				await mkdir(userRoot, { recursive: true, mode: 0o700 });
				const linkPath = join(userRoot, name);
				try {
					await lstat(linkPath);
					return { ok: false, error: `plugin "${name}" already exists in ${userRoot}` };
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
				await symlink(target, linkPath, process.platform === "win32" ? "junction" : "dir");
				const record = await runApply("plugin link");
				return {
					ok: true,
					name,
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "plugin unlink": {
				const name = simplePluginName(request.name);
				const linkPath = join(dataDir, "plugins", name);
				let info: Awaited<ReturnType<typeof lstat>>;
				try {
					info = await lstat(linkPath);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						return { ok: false, error: `plugin "${name}" is not linked` };
					}
					throw error;
				}
				if (!info.isSymbolicLink()) return { ok: false, error: `plugin "${name}" is not a link` };
				await unlink(linkPath);
				const record = await runApply("plugin unlink");
				return {
					ok: true,
					name,
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "plugin install": {
				const source = installSource(request.source);
				const allowed = switches.policy().sources;
				if (!allowed.includes(source.kind)) {
					return { ok: false, error: `plugin sources of kind "${source.kind}" are not allowed by policy` };
				}
				const installed = await app.plugins.install(source, context);
				const name = installNameOf(source);
				await lock.record(name, source, installed);
				const record = await runApply("plugin install");
				return {
					ok: true,
					name,
					installed: [...installed],
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "plugin remove": {
				const name = installName(request.name);
				if (switches.isRequired(name))
					return { ok: false, error: `plugin "${name}" is required and cannot be removed` };
				const target = join(userRoot, name);
				let info: Awaited<ReturnType<typeof lstat>>;
				try {
					info = await lstat(target);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						// The directory is gone: clear any stale lock entry so the drift report can settle.
						await lock.forget(name);
						return { ok: false, error: `plugin "${name}" is not installed in the user plugins root` };
					}
					throw error;
				}
				if (info.isSymbolicLink()) await unlink(target);
				else await rm(target, { recursive: true, force: true });
				await lock.forget(name);
				const record = await runApply("plugin remove");
				return {
					ok: true,
					name,
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "plugin updates": {
				const name = request.name === undefined ? undefined : installName(request.name);
				try {
					const report = await checkPluginUpdates(lock, userRoot, {
						...(name === undefined ? {} : { name }),
						...(options.updateCheck?.registry === undefined ? {} : { registry: options.updateCheck.registry }),
						...(options.updateCheck?.timeoutMs === undefined ? {} : { timeoutMs: options.updateCheck.timeoutMs }),
					});
					return {
						ok: true,
						checkedAt: report.checkedAt,
						updates: report.plugins,
					};
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "plugin update": {
				const name = installName(request.name);
				const entry = lock.entry(name);
				if (entry === undefined) {
					return {
						ok: false,
						error: `plugin "${name}" is not in the plugin lock; install it with plugin install`,
					};
				}
				const source = request.source === undefined ? entry.source : installSource(request.source);
				const allowed = switches.policy().sources;
				if (!allowed.includes(source.kind)) {
					return { ok: false, error: `plugin sources of kind "${source.kind}" are not allowed by policy` };
				}
				const target = join(userRoot, name);
				if (!(await isDirectory(target))) {
					return { ok: false, error: `plugin "${name}" is not installed in the user plugins root` };
				}
				// The current copy is set aside before anything touches it: a failed install restores it, and a
				// successful one leaves it as the rollback point.
				const backup = await backupCurrent(dataDir, name, target, entry.source, entry.plugins);
				let installed: readonly string[];
				try {
					installed = await app.plugins.install(source, context);
				} catch (error) {
					await rm(target, { recursive: true, force: true });
					await rename(backup.dir, target);
					const failed = await runApply("plugin update");
					return {
						ok: false,
						error: `plugin update failed, the previous copy was restored: ${errorText(error)}`,
						plugins: await pluginSummary(app, switches, lock, userRoot),
						changes: { steps: failed.steps, restartNeeded: failed.restartNeeded },
						lastApply: failed,
					};
				}
				await lock.update(name, source, installed);
				const record = await runApply("plugin update");
				return {
					ok: true,
					name,
					source,
					installed: [...installed],
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "plugin rollback": {
				const name = installName(request.name);
				const backup = await latestBackup(dataDir, name);
				if (backup === undefined) {
					return { ok: false, error: `no backup of "${name}" to roll back to` };
				}
				const target = join(userRoot, name);
				if (await isDirectory(target)) {
					// The current copy is set aside, never destroyed: a rollback may itself be rolled forward.
					const aside = `${backup.dir}-current`;
					await rm(aside, { recursive: true, force: true });
					await rename(target, aside);
				} else {
					await rm(target, { force: true });
					await mkdir(dirname(target), { recursive: true, mode: 0o700 });
				}
				await rename(backup.dir, target);
				if (lock.entry(name) === undefined) await lock.record(name, backup.meta.source, backup.meta.plugins);
				else await lock.update(name, backup.meta.source, backup.meta.plugins);
				const record = await runApply("plugin rollback");
				return {
					ok: true,
					name,
					source: backup.meta.source,
					plugins: await pluginSummary(app, switches, lock, userRoot),
					changes: { steps: record.steps, restartNeeded: record.restartNeeded },
					lastApply: record,
				};
			}
			case "extension list": {
				return {
					ok: true,
					extensions: await extensionList(),
					marketplaces: extensionStore.marketplaces(),
				};
			}
			case "extension marketplace": {
				const list = await extensionStore.marketplaceList();
				const extensions = await extensionList();
				return {
					ok: true,
					entries: [...builtinMarketplaceEntries(extensions), ...list.entries],
					sources: list.sources,
					errors: list.errors,
				};
			}
			case "extension marketplace add": {
				const url = typeof request.url === "string" ? request.url.trim() : "";
				if (url === "") return { ok: false, error: "marketplace source needs a URL or folder" };
				try {
					const source = await extensionStore.addMarketplace(
						url,
						typeof request.name === "string" ? request.name : undefined,
					);
					return { ok: true, source, sources: extensionStore.marketplaces() };
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "extension marketplace remove": {
				const id = typeof request.id === "string" ? request.id.trim() : "";
				if (id === "") return { ok: false, error: "marketplace id is required" };
				try {
					await extensionStore.removeMarketplace(id);
					return { ok: true, sources: extensionStore.marketplaces() };
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "extension install": {
				try {
					if (typeof request.marketplaceId === "string" && typeof request.name === "string") {
						const resolved = await extensionStore.resolveMarketplaceEntry(request.marketplaceId, request.name);
						if (resolved.source.kind === "claude-git" && !switches.policy().sources.includes("git")) {
							return { ok: false, error: 'extension sources of kind "git" are not allowed by policy' };
						}
						const record = await extensionStore.installClaude(resolved.source, {
							marketplace: { id: request.marketplaceId, name: resolved.marketplaceName },
						});
						return { ok: true, extension: record, extensions: await extensionList() };
					}
					const source = request.source;
					const claudeKind = claudeSourceOf(source);
					if (claudeKind !== undefined) {
						const value = source as Record<string, unknown>;
						if (claudeKind === "claude-local") {
							if (typeof value.path !== "string" || value.path.trim() === "") {
								return { ok: false, error: "Claude plugin local source needs a folder path" };
							}
							const record = await extensionStore.installClaude({ kind: "claude-local", path: value.path });
							return { ok: true, extension: record, extensions: await extensionList() };
						}
						if (!switches.policy().sources.includes("git")) {
							return { ok: false, error: 'extension sources of kind "git" are not allowed by policy' };
						}
						if (typeof value.git !== "string" || value.git.trim() === "") {
							return { ok: false, error: "Claude plugin git source needs a repository" };
						}
						const record = await extensionStore.installClaude({
							kind: "claude-git",
							git: value.git,
							ref: typeof value.ref === "string" && value.ref.trim() !== "" ? value.ref : "main",
						});
						return { ok: true, extension: record, extensions: await extensionList() };
					}
					if (source !== undefined && source !== null) {
						const result = await dispatch({ command: "plugin install", source });
						return { ...result, extensions: await extensionList() };
					}
					return { ok: false, error: "extension install needs a source or marketplace entry" };
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "extension toggle": {
				const name = typeof request.name === "string" ? request.name : "";
				if (name === "") return { ok: false, error: "extension name is required" };
				const enabled = request.enabled !== false;
				try {
					if (extensionStore.claudePlugin(name) !== undefined) {
						await extensionStore.setClaudeEnabled(name, enabled);
						return { ok: true, name, enabled, extensions: await extensionList() };
					}
					const result = await dispatch({ command: enabled ? "plugin on" : "plugin off", name });
					return { ...result, extensions: await extensionList() };
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "extension remove": {
				const name = typeof request.name === "string" ? request.name : "";
				if (name === "") return { ok: false, error: "extension name is required" };
				try {
					if (extensionStore.claudePlugin(name) !== undefined) {
						await extensionStore.removeClaude(name);
						return { ok: true, name, extensions: await extensionList() };
					}
					const result = await dispatch({ command: "plugin remove", name });
					return { ...result, extensions: await extensionList() };
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "extension update": {
				const name = typeof request.name === "string" ? request.name : "";
				if (name === "") return { ok: false, error: "extension name is required" };
				try {
					if (extensionStore.claudePlugin(name) !== undefined) {
						const record = await extensionStore.updateClaude(name);
						return { ok: true, extension: record, extensions: await extensionList() };
					}
					const result = await dispatch({
						command: "plugin update",
						name,
						...(request.source === undefined ? {} : { source: request.source }),
					});
					return { ...result, extensions: await extensionList() };
				} catch (error) {
					return { ok: false, error: errorText(error) };
				}
			}
			case "extension rollback": {
				const name = typeof request.name === "string" ? request.name : "";
				if (name === "") return { ok: false, error: "extension name is required" };
				if (extensionStore.claudePlugin(name) !== undefined) {
					return { ok: false, error: `rollback is not available for Claude plugin "${name}"` };
				}
				const result = await dispatch({ command: "plugin rollback", name });
				return { ...result, extensions: await extensionList() };
			}
			case "reach status": {
				if (reach === undefined) return { ok: false, error: "reach is disabled" };
				return { ok: true, reach: await reach.statuses() };
			}
			case "reach on": {
				if (reach === undefined) return { ok: false, error: "reach is disabled" };
				const id = request.provider;
				if (id !== "local" && id !== "tailscale" && id !== "cloudflare") {
					return { ok: false, error: `unknown reach provider: ${String(id)}` };
				}
				const options: {
					mode?: "serve" | "funnel";
					token?: string;
					hostname?: string;
					quick?: boolean;
				} = {};
				if (request.mode === "serve" || request.mode === "funnel") options.mode = request.mode;
				if (typeof request.token === "string") options.token = request.token;
				if (typeof request.hostname === "string") options.hostname = request.hostname;
				if (request.quick === true) options.quick = true;
				const status = await reach.enable(id as ReachId, options);
				await bindHosts();
				return { ok: true, reach: status };
			}
			case "reach off": {
				if (reach === undefined) return { ok: false, error: "reach is disabled" };
				const id = request.provider;
				if (id !== "tailscale" && id !== "cloudflare") {
					return { ok: false, error: `unknown reach provider: ${String(id)}` };
				}
				const status = await reach.disable(id);
				await bindHosts();
				return { ok: true, reach: status };
			}
			case "stop": {
				setImmediate(() => void close());
				return { ok: true, stopping: true };
			}
			default:
				return { ok: false, error: `unknown command: ${request.command}` };
		}
	};

	if (options.control !== false) {
		control = await startControlServer(socketPath, dispatch);
	}

	return {
		app,
		info,
		reach,
		pluginSwitches: switches,
		pluginLock: lock,
		lastApply,
		close,
		closed: closedPromise,
	};
}

/** Calls the server over HTTP as the owner (bearer token from the owner token file). */
export async function platformFetch(platform: PlatformServer, path: string, init: RequestInit = {}): Promise<Response> {
	const token = (await readFile(platform.app.ownerTokenFile, "utf8")).trim();
	const headers = new Headers(init.headers);
	headers.set("authorization", `Bearer ${token}`);
	return fetch(new URL(path, platform.info.url), { ...init, headers });
}

/** Sends a control request to the running server for `dataDir`. */
export function requestServer(dataDir: string, request: ControlRequest, timeoutMs?: number): Promise<ControlResponse> {
	return controlRequest(resolve(dataDir), request, timeoutMs);
}
