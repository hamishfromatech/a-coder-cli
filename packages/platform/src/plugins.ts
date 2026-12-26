// Plugin switches and the owner's policy: which plugins load, which stay excluded, and which the app cannot run
// without. The switch file lives in the config directory (`plugins.json`); the policy file (`policy.json`) is
// closed so a typo fails closed rather than silently leaving a denied plugin loaded. Selection happens in Chord's
// `select` hook after every discovery, so applying a switch does not need a restart.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Discovery, PluginChoice } from "@earendil-works/chord/plugins";

export type PluginPolicy = {
	readonly required: readonly string[];
	readonly deny: readonly string[];
	/** Source kinds install and update may use; default both, an explicit empty list allows none. */
	readonly sources: readonly ("git" | "npm")[];
};

export class PluginConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PluginConfigError";
	}
}

/** The plugins the app needs to run its built-in behaviour (reach owns the HTTP host allowlist). */
export const CORE_REQUIRED_PLUGINS: readonly string[] = ["reach"];

const EMPTY_POLICY: PluginPolicy = { required: [], deny: [], sources: ["git", "npm"] };

function sourceList(value: unknown, path: string): readonly ("git" | "npm")[] {
	if (value === undefined) return ["git", "npm"];
	if (!Array.isArray(value)) throw new PluginConfigError(`${path}: plugins.sources must be a list`);
	const kinds: ("git" | "npm")[] = [];
	for (const entry of value) {
		if (entry !== "git" && entry !== "npm") {
			throw new PluginConfigError(`${path}: plugins.sources entries must be "git" or "npm"`);
		}
		if (!kinds.includes(entry)) kinds.push(entry);
	}
	return kinds;
}

function stringList(value: unknown, field: string, path: string): readonly string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
		throw new PluginConfigError(`${path}: ${field} must be a list of plugin names`);
	}
	return [...new Set(value as string[])];
}

/** Reads `<configDir>/policy.json`; a missing file is empty policy, malformed or unknown fields fail closed. */
export async function loadPluginPolicy(configDir: string): Promise<PluginPolicy> {
	const path = join(configDir, "policy.json");
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_POLICY;
		throw error;
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		throw new PluginConfigError(`${path}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
	}
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		throw new PluginConfigError(`${path}: expected a JSON object`);
	}
	const record = raw as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (key !== "plugins") throw new PluginConfigError(`${path}: unknown field "${key}"`);
	}
	const plugins = record.plugins;
	if (plugins === undefined) return EMPTY_POLICY;
	if (plugins === null || typeof plugins !== "object" || Array.isArray(plugins)) {
		throw new PluginConfigError(`${path}: plugins must be an object`);
	}
	const section = plugins as Record<string, unknown>;
	for (const key of Object.keys(section)) {
		if (key !== "required" && key !== "deny" && key !== "sources") {
			throw new PluginConfigError(`${path}: plugins.${key} is not a known policy field`);
		}
	}
	const required = stringList(section.required, "plugins.required", path);
	const deny = stringList(section.deny, "plugins.deny", path);
	const sources = sourceList(section.sources, path);
	return { required, deny, sources };
}

type SwitchState = {
	readonly version: 1;
	readonly off: readonly string[];
	readonly on: readonly string[];
};

const EMPTY_SWITCHES: SwitchState = { version: 1, off: [], on: [] };

/** The owner's live plugin switches; `select` reads the current state on every discovery. */
export class PluginSwitches {
	readonly #path: string;
	readonly #policy: PluginPolicy;
	readonly #required: ReadonlySet<string>;
	#state: SwitchState;
	#queue: Promise<void> = Promise.resolve();

	private constructor(path: string, policy: PluginPolicy, state: SwitchState) {
		this.#path = path;
		this.#policy = policy;
		this.#state = state;
		this.#required = new Set([...CORE_REQUIRED_PLUGINS, ...policy.required]);
	}

	static async load(configDir: string): Promise<PluginSwitches> {
		const policy = await loadPluginPolicy(configDir);
		const path = join(configDir, "plugins.json");
		let text: string;
		try {
			text = await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT")
				return new PluginSwitches(path, policy, EMPTY_SWITCHES);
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
			if (key !== "version" && key !== "off" && key !== "on") {
				throw new PluginConfigError(`${path}: unknown field "${key}"`);
			}
		}
		if (record.version !== undefined && record.version !== 1) {
			throw new PluginConfigError(`${path}: unsupported version ${String(record.version)}`);
		}
		const off = stringList(record.off, "off", path);
		const on = stringList(record.on, "on", path);
		const overlap = off.filter((name) => on.includes(name));
		if (overlap.length > 0) {
			throw new PluginConfigError(`${path}: plugin(s) both on and off: ${overlap.join(", ")}`);
		}
		return new PluginSwitches(path, policy, { version: 1, off, on });
	}

	required(): ReadonlySet<string> {
		return this.#required;
	}

	policy(): PluginPolicy {
		return this.#policy;
	}

	/** A snapshot of the switch file for status reports. */
	status(): {
		readonly version: 1;
		readonly off: readonly string[];
		readonly on: readonly string[];
		readonly required: readonly string[];
		readonly policy: PluginPolicy;
	} {
		return {
			...this.#state,
			required: [...this.#required].sort(),
			policy: this.#policy,
		};
	}

	isRequired(name: string): boolean {
		return this.#required.has(name);
	}

	/** Chord's `select` hook: required plugins always load; denied or switched-off plugins stay excluded. */
	select(): (found: Discovery, context: Context) => Promise<ReadonlyMap<string, PluginChoice>> {
		return async (found) => {
			void found;
			const choices = new Map<string, PluginChoice>();
			const denied = new Set(this.#policy.deny);
			for (const plugin of found.plugins) {
				const name = plugin.name;
				if (this.#required.has(name)) {
					choices.set(name, { kind: "load", required: true });
					continue;
				}
				if (denied.has(name)) {
					choices.set(name, { kind: "exclude", reason: "denied by policy" });
					continue;
				}
				if (this.#state.off.includes(name)) {
					choices.set(name, { kind: "exclude", reason: "switched off" });
					continue;
				}
				if (this.#state.on.includes(name)) {
					choices.set(name, { kind: "load", required: plugin.required });
				}
			}
			return choices;
		};
	}

	async disable(name: string): Promise<void> {
		if (this.#required.has(name)) throw new Error(`plugin "${name}" is required and cannot be disabled`);
		if (this.#policy.deny.includes(name)) throw new Error(`plugin "${name}" is denied by policy`);
		if (this.#state.off.includes(name)) return;
		if (this.#policy.required.includes(name)) throw new Error(`plugin "${name}" is required by policy`);
		const next: SwitchState = {
			version: 1,
			off: [...this.#state.off, name].sort(),
			on: this.#state.on.filter((entry) => entry !== name),
		};
		await this.#write(next);
	}

	async enable(name: string): Promise<void> {
		if (this.#policy.deny.includes(name)) throw new Error(`plugin "${name}" is denied by policy`);
		if (this.#state.on.includes(name) && !this.#state.off.includes(name)) return;
		const next: SwitchState = {
			version: 1,
			off: this.#state.off.filter((entry) => entry !== name),
			on: this.#state.on.includes(name) ? this.#state.on : [...this.#state.on, name].sort(),
		};
		await this.#write(next);
	}

	async #write(next: SwitchState): Promise<void> {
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
