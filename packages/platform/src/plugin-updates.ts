// Read-only plugin update checks: compares each locked plugin's installed copy with what its git remote or npm
// registry offers. Nothing is fetched into the plugins root and nothing is applied.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PluginSource } from "@earendil-works/chord/plugins";
import type { PluginLock } from "./sources.ts";

const execFileAsync = promisify(execFile);

export type PluginUpdateEntry = {
	readonly name: string;
	readonly source: PluginSource;
	readonly current?: string;
	readonly latest?: string;
	readonly updateAvailable: boolean;
	readonly status: "current" | "available" | "failed";
	readonly error?: string;
};

export type PluginUpdateReport = {
	readonly checkedAt: string;
	readonly plugins: readonly PluginUpdateEntry[];
};

export type PluginUpdateOptions = {
	/** npm registry base URL; defaults to `A_CODER_NPM_REGISTRY` or `https://registry.npmjs.org`. */
	readonly registry?: string;
	/** Per-command or per-request timeout in milliseconds. */
	readonly timeoutMs?: number;
	/** Limit the check to one locked plugin name. */
	readonly name?: string;
};

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function validSourcePart(value: string, what: string): void {
	if (value === "" || value.startsWith("-")) throw new Error(`${what} "${value}" is refused`);
}

/** Compares semantic versions (missing numeric segments count as zero; a prerelease sorts below its release). */
export function compareVersions(left: string, right: string): number {
	const parse = (value: string): { readonly parts: number[]; readonly pre: string[] } => {
		const clean = value.trim().replace(/^v/, "").split("+")[0] ?? "";
		const [main = "", ...rest] = clean.split("-");
		const pre = rest.join("-");
		return {
			parts: main.split(".").map((part) => {
				const number = Number.parseInt(part, 10);
				return Number.isFinite(number) ? number : 0;
			}),
			pre: pre === "" ? [] : pre.split("."),
		};
	};
	const a = parse(left);
	const b = parse(right);
	const count = Math.max(a.parts.length, b.parts.length);
	for (let index = 0; index < count; index += 1) {
		const difference = (a.parts[index] ?? 0) - (b.parts[index] ?? 0);
		if (difference !== 0) return difference;
	}
	if (a.pre.length === 0 && b.pre.length === 0) return 0;
	if (a.pre.length === 0) return 1;
	if (b.pre.length === 0) return -1;
	const preCount = Math.max(a.pre.length, b.pre.length);
	for (let index = 0; index < preCount; index += 1) {
		const x = a.pre[index];
		const y = b.pre[index];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		if (x === y) continue;
		const xNumber = /^\d+$/.test(x);
		const yNumber = /^\d+$/.test(y);
		if (xNumber && yNumber) return Number(x) - Number(y);
		if (xNumber) return -1;
		if (yNumber) return 1;
		return x.localeCompare(y);
	}
	return 0;
}

async function git(cwd: string, args: readonly string[], timeoutMs: number): Promise<string> {
	const { stdout } = await execFileAsync("git", [...args], {
		cwd,
		timeout: timeoutMs,
		maxBuffer: 4 * 1024 * 1024,
	});
	return stdout.trim();
}

function remoteRefs(output: string): Map<string, string> {
	const refs = new Map<string, string>();
	for (const line of output.split("\n")) {
		const match = /^([0-9a-f]{7,64})\s+(\S+)$/.exec(line.trim());
		if (match !== null) refs.set(match[2]!, match[1]!);
	}
	return refs;
}

function remoteCommit(refs: ReadonlyMap<string, string>, ref: string): string | undefined {
	if (ref === "HEAD") return refs.get("HEAD");
	if (ref.startsWith("refs/")) return refs.get(ref) ?? refs.get(`${ref}^{}`);
	const annotatedTag = refs.get(`refs/tags/${ref}^{}`);
	if (annotatedTag !== undefined) return annotatedTag;
	return refs.get(`refs/heads/${ref}`) ?? refs.get(`refs/tags/${ref}`) ?? refs.get(ref);
}

async function checkGit(
	entry: { readonly source: Extract<PluginSource, { readonly kind: "git" }> },
	target: string,
	timeoutMs: number,
): Promise<{ readonly current: string; readonly latest: string; readonly updateAvailable: boolean }> {
	validSourcePart(entry.source.git, "git repository");
	validSourcePart(entry.source.ref, "git ref");
	const current = await git(target, ["rev-parse", "HEAD"], timeoutMs);
	// A commit pin is already exact: installing the same ref again would fetch the same commit.
	if (/^[0-9a-f]{7,64}$/i.test(entry.source.ref)) {
		return { current, latest: current, updateAvailable: false };
	}
	const output = await git(target, ["ls-remote", entry.source.git], timeoutMs);
	const latest = remoteCommit(remoteRefs(output), entry.source.ref);
	if (latest === undefined) throw new Error(`remote has no ref "${entry.source.ref}"`);
	return { current, latest, updateAvailable: latest !== current };
}

type RegistryDocument = {
	readonly "dist-tags"?: Record<string, unknown>;
	readonly versions?: Record<string, unknown>;
};

function pickNpmVersion(document: RegistryDocument, wanted: string): string | undefined {
	const tags = document["dist-tags"];
	if (tags !== undefined && typeof tags[wanted] === "string") return tags[wanted] as string;
	const versions = document.versions;
	if (versions !== undefined && versions[wanted] !== undefined) return wanted;
	// Common range forms: caret, tilde and `>=x` pick the greatest published version satisfying the bound.
	const match = /^(?:\^|~|>=)?(v?\d+(?:\.\d+){0,2})$/.exec(wanted.trim());
	if (match === null || versions === undefined) return undefined;
	const bound = match[1]!;
	if (wanted.startsWith("^")) {
		const parts = bound
			.replace(/^v/, "")
			.split(".")
			.map((part) => Number(part));
		const major = parts[0] ?? 0;
		const maxMajor = major === 0 ? 0 : major + 1;
		const candidates = Object.keys(versions).filter((version) => {
			const parsed = version
				.replace(/^v/, "")
				.split(".")
				.map((part) => Number(part));
			const candidateMajor = parsed[0] ?? 0;
			const candidateMinor = parsed[1] ?? 0;
			if (major === 0) {
				const minor = parts[1] ?? 0;
				return candidateMajor === 0 && (minor === 0 ? candidateMinor === 0 : candidateMinor === minor);
			}
			return candidateMajor >= major && candidateMajor < maxMajor;
		});
		return candidates.sort(compareVersions).at(-1);
	}
	const candidates = Object.keys(versions).filter((version) => compareVersions(version, bound) >= 0);
	return candidates.sort(compareVersions).at(-1);
}

async function checkNpm(
	entry: { readonly source: Extract<PluginSource, { readonly kind: "npm" }> },
	target: string,
	options: PluginUpdateOptions,
): Promise<{ readonly current: string; readonly latest: string; readonly updateAvailable: boolean }> {
	validSourcePart(entry.source.npm, "npm package");
	validSourcePart(entry.source.version, "npm version");
	const manifestRaw: unknown = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
	if (manifestRaw === null || typeof manifestRaw !== "object" || Array.isArray(manifestRaw)) {
		throw new Error("installed package.json is not a JSON object");
	}
	const current = (manifestRaw as { readonly version?: unknown }).version;
	if (typeof current !== "string" || current === "") throw new Error("installed package.json has no version");
	const registry = (options.registry ?? process.env.A_CODER_NPM_REGISTRY ?? "https://registry.npmjs.org").replace(
		/\/+$/,
		"",
	);
	const packagePath = entry.source.npm.startsWith("@")
		? entry.source.npm.replace("/", "%2f")
		: encodeURIComponent(entry.source.npm);
	const timeoutMs = options.timeoutMs ?? 15_000;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	timer.unref();
	let response: Response;
	try {
		response = await fetch(`${registry}/${packagePath}`, {
			headers: { accept: "application/vnd.npm.install-v1+json" },
			signal: controller.signal,
		});
	} finally {
		clearTimeout(timer);
	}
	if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${entry.source.npm}`);
	const document = (await response.json()) as RegistryDocument;
	const latest = pickNpmVersion(document, entry.source.version);
	if (latest === undefined) {
		throw new Error(`registry has no version matching "${entry.source.version}" of ${entry.source.npm}`);
	}
	return { current, latest, updateAvailable: compareVersions(latest, current) > 0 };
}

/** Checks each locked plugin against its source. Individual failures are reported per plugin, not thrown. */
export async function checkPluginUpdates(
	lock: PluginLock,
	userRoot: string,
	options: PluginUpdateOptions = {},
): Promise<PluginUpdateReport> {
	const names = options.name === undefined ? lock.names() : [options.name];
	if (options.name !== undefined && lock.entry(options.name) === undefined) {
		throw new Error(`plugin "${options.name}" is not in the plugin lock`);
	}
	const timeoutMs = options.timeoutMs ?? 15_000;
	const plugins: PluginUpdateEntry[] = [];
	for (const name of names) {
		const entry = lock.entry(name);
		if (entry === undefined) continue;
		const target = join(userRoot, name);
		try {
			const checked =
				entry.source.kind === "git"
					? await checkGit({ source: entry.source }, target, timeoutMs)
					: await checkNpm({ source: entry.source }, target, options);
			plugins.push({
				name,
				source: entry.source,
				current: checked.current,
				latest: checked.latest,
				updateAvailable: checked.updateAvailable,
				status: checked.updateAvailable ? "available" : "current",
			});
		} catch (error) {
			plugins.push({
				name,
				source: entry.source,
				updateAvailable: false,
				status: "failed",
				error: errorText(error),
			});
		}
	}
	return { checkedAt: new Date().toISOString(), plugins };
}
