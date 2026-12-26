// The plugin source lock: which git repository or npm package each installed plugins-root directory came from, when,
// and what the previous copy was. The lock lives in the config directory (`plugin-lock.json`) beside the switches and
// the policy and fails closed on malformed input, like both. Updates set the current copy aside under
// `<dataDir>/plugin-backups/<name>/<at>` (its meta beside the copy as `<at>.json`) before installing the new one, so
// `plugin rollback` can restore the previous copy — even after the plugin was removed, since removal keeps the backup.

import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginSource } from "@earendil-works/chord/plugins";
import { PluginConfigError } from "./plugins.ts";

/** The source a copy was set aside from: enough to restore it and to re-lock its source on rollback. */
export type BackupMeta = {
	readonly source: PluginSource;
	readonly plugins: readonly string[];
	readonly at: string;
};

/** What a backup slot recorded when the copy was set aside (the slot's own name is its `at`). */
export type SourcePrevious = {
	readonly source: PluginSource;
	readonly plugins: readonly string[];
	readonly at: string;
};

/** One lock entry: the install directory's source, its plugins, and (after an update or rollback) the prior source. */
export type SourceRecord = {
	readonly source: PluginSource;
	readonly plugins: readonly string[];
	readonly installedAt: string;
	readonly updatedAt?: string;
	readonly previous?: SourcePrevious;
};

type LockState = {
	readonly version: 1;
	readonly plugins: Record<string, SourceRecord>;
};

const EMPTY_LOCK: LockState = { version: 1, plugins: {} };

/** An install directory name: a lower-case folder name, or a scoped npm package (`@scope/name`). */
const LOCK_KEY = /^(@[a-z0-9-~][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export function pluginBackupRoot(dataDir: string): string {
	return join(dataDir, "plugin-backups");
}

function slotDir(dataDir: string, name: string, at: string): string {
	return join(pluginBackupRoot(dataDir), name, at);
}

function metaPath(dataDir: string, name: string, at: string): string {
	return `${slotDir(dataDir, name, at)}.json`;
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

function isSource(value: unknown): value is PluginSource {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const source = value as Record<string, unknown>;
	if (source.kind === "git") return typeof source.git === "string" && typeof source.ref === "string";
	if (source.kind === "npm") return typeof source.npm === "string" && typeof source.version === "string";
	return false;
}

function isPrevious(value: unknown): value is SourcePrevious {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const previous = value as Record<string, unknown>;
	return isSource(previous.source) && Array.isArray(previous.plugins) && typeof previous.at === "string";
}

function isMeta(value: unknown): value is BackupMeta {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const meta = value as Record<string, unknown>;
	if (!isSource(meta.source)) return false;
	if (!Array.isArray(meta.plugins) || meta.plugins.some((entry) => typeof entry !== "string")) return false;
	return typeof meta.at === "string";
}

function isRecord(value: unknown): value is SourceRecord {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	if (!isSource(record.source)) return false;
	if (!Array.isArray(record.plugins) || record.plugins.some((entry) => typeof entry !== "string")) return false;
	if (typeof record.installedAt !== "string") return false;
	if (record.updatedAt !== undefined && typeof record.updatedAt !== "string") return false;
	if (record.previous !== undefined && !isPrevious(record.previous)) return false;
	return true;
}

/** The owner's plugin source lock; `record`/`update`/`forget` serialize through one write queue, tmp + rename. */
export class PluginLock {
	readonly #path: string;
	#state: LockState;
	#queue: Promise<void> = Promise.resolve();

	private constructor(path: string, state: LockState) {
		this.#path = path;
		this.#state = state;
	}

	/** Reads `<configDir>/plugin-lock.json`; a missing file is an empty lock, malformed or unknown fields fail closed. */
	static async load(configDir: string): Promise<PluginLock> {
		const path = join(configDir, "plugin-lock.json");
		let text: string;
		try {
			text = await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return new PluginLock(path, EMPTY_LOCK);
			throw error;
		}
		let raw: unknown;
		try {
			raw = JSON.parse(text);
		} catch (error) {
			throw new PluginConfigError(
				`${path}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
			);
		}
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
			throw new PluginConfigError(`${path}: expected a JSON object`);
		}
		const record = raw as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			if (key !== "version" && key !== "plugins") throw new PluginConfigError(`${path}: unknown field "${key}"`);
		}
		if (record.version !== undefined && record.version !== 1) {
			throw new PluginConfigError(`${path}: unsupported version ${String(record.version)}`);
		}
		const plugins = record.plugins;
		if (plugins === undefined) return new PluginLock(path, EMPTY_LOCK);
		if (plugins === null || typeof plugins !== "object" || Array.isArray(plugins)) {
			throw new PluginConfigError(`${path}: plugins must be an object`);
		}
		const entries = plugins as Record<string, unknown>;
		const state: Record<string, SourceRecord> = {};
		for (const [name, value] of Object.entries(entries)) {
			if (!LOCK_KEY.test(name)) throw new PluginConfigError(`${path}: "${name}" is not a plugin install directory`);
			if (!isRecord(value)) {
				throw new PluginConfigError(`${path}: ${name} is not a source record`);
			}
			state[name] = value;
		}
		return new PluginLock(path, { version: 1, plugins: state });
	}

	/** The entry of an install directory, if the lock holds one. */
	entry(name: string): SourceRecord | undefined {
		return this.#state.plugins[name];
	}

	/** The locked install directory names, sorted. */
	names(): string[] {
		return Object.keys(this.#state.plugins).sort();
	}

	/** A snapshot of the lock for status reports. */
	status(): Record<string, SourceRecord> {
		return JSON.parse(JSON.stringify(this.#state.plugins)) as Record<string, SourceRecord>;
	}

	/** Records (or re-records) `name`'s source after a fresh install. */
	async record(name: string, source: PluginSource, plugins: readonly string[]): Promise<void> {
		const entry: SourceRecord = { source, plugins: [...plugins], installedAt: new Date().toISOString() };
		await this.#write({ version: 1, plugins: { ...this.#state.plugins, [name]: entry } });
	}

	/** Records `name`'s new source after an update or a rollback, keeping the prior source as `previous`. */
	async update(name: string, source: PluginSource, plugins: readonly string[]): Promise<void> {
		const current = this.#state.plugins[name];
		const at = new Date().toISOString();
		const entry: SourceRecord = {
			source,
			plugins: [...plugins],
			installedAt: current?.installedAt ?? at,
			updatedAt: at,
			...(current === undefined ? {} : { previous: { source: current.source, plugins: [...current.plugins], at } }),
		};
		await this.#write({ version: 1, plugins: { ...this.#state.plugins, [name]: entry } });
	}

	/** Drops `name`'s entry (its backups stay, so a rollback can still restore the plugin). */
	async forget(name: string): Promise<void> {
		if (this.#state.plugins[name] === undefined) return;
		const plugins = { ...this.#state.plugins };
		delete plugins[name];
		await this.#write({ version: 1, plugins });
	}

	async #write(next: LockState): Promise<void> {
		this.#state = next;
		const save = async (): Promise<void> => {
			await mkdir(join(this.#path, ".."), { recursive: true, mode: 0o700 });
			const temp = `${this.#path}.${process.pid}.tmp`;
			await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
			await rename(temp, this.#path);
		};
		const write = this.#queue.then(save, save);
		this.#queue = write.then(
			() => undefined,
			() => undefined,
		);
		await write;
	}
}

/**
 * Sets the current copy of `name` aside: renames `target` to a fresh backup slot and writes the slot's meta beside
 * it. Returns the slot's name and path. The caller restores the slot (or sets it aside again) around the new copy.
 */
export async function backupCurrent(
	dataDir: string,
	name: string,
	target: string,
	source: PluginSource,
	plugins: readonly string[],
): Promise<{ readonly at: string; readonly dir: string }> {
	const parent = join(pluginBackupRoot(dataDir), name);
	await mkdir(parent, { recursive: true, mode: 0o700 });
	const base = new Date().toISOString();
	let at = base;
	for (let suffix = 2; await exists(slotDir(dataDir, name, at)); suffix += 1) at = `${base}-${suffix}`;
	const dir = slotDir(dataDir, name, at);
	await rename(target, dir);
	const meta: BackupMeta = { source, plugins: [...plugins], at };
	await writeFile(metaPath(dataDir, name, at), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
	return { at, dir };
}

/** The most recent backup slot of `name` whose copy is still there, or `undefined` when there is none. */
export async function latestBackup(
	dataDir: string,
	name: string,
): Promise<{ readonly at: string; readonly dir: string; readonly meta: BackupMeta } | undefined> {
	const parent = join(pluginBackupRoot(dataDir), name);
	let entries: string[];
	try {
		entries = await readdir(parent);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	const slots = entries
		.filter((entry) => entry.endsWith(".json"))
		.map((entry) => entry.slice(0, -".json".length))
		.sort()
		.reverse();
	for (const at of slots) {
		const dir = slotDir(dataDir, name, at);
		if (!(await exists(dir))) continue;
		const path = metaPath(dataDir, name, at);
		let raw: unknown;
		try {
			raw = JSON.parse(await readFile(path, "utf8"));
		} catch (error) {
			throw new PluginConfigError(
				`${path}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
			);
		}
		if (!isMeta(raw)) throw new PluginConfigError(`${path}: not a backup record`);
		return { at, dir, meta: raw };
	}
	return undefined;
}
