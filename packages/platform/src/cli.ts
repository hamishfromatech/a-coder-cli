// The `a-coder-platform` command: starts the loopback platform server, talks to a running one over its local
// control socket, and scaffolds or checks plugin folders. (The main `a-coder` CLI gains a `server` alias later.)

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	type ControlResponse,
	defaultConfigDir,
	defaultDataDir,
	loadPluginTrust,
	requestServer,
	type ServerInfo,
	serverInfoPath,
	signPluginFolder,
	startPlatform,
	verifyPluginFolder,
} from "./index.ts";

type Parsed = {
	readonly positional: string[];
	readonly flags: Map<string, string | true>;
};

function parseArgs(argv: readonly string[]): Parsed {
	const positional: string[] = [];
	const flags = new Map<string, string | true>();
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index]!;
		if (arg.startsWith("--")) {
			const eq = arg.indexOf("=");
			if (eq > 0) {
				flags.set(arg.slice(2, eq), arg.slice(eq + 1));
			} else {
				const next = argv[index + 1];
				if (next !== undefined && !next.startsWith("--")) {
					flags.set(arg.slice(2), next);
					index++;
				} else {
					flags.set(arg.slice(2), true);
				}
			}
		} else {
			positional.push(arg);
		}
	}
	return { positional, flags };
}

function stringFlag(parsed: Parsed, name: string): string | undefined {
	const value = parsed.flags.get(name);
	return typeof value === "string" ? value : undefined;
}

/** Parses `--session-mcp` as a JSON array of MCP server configs; the session worker validates each entry. */
function mcpServersFlag(value: string): readonly JsonValue[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch (error) {
		throw new Error(`--session-mcp needs a JSON array of MCP server configs: ${(error as Error).message}`);
	}
	if (!Array.isArray(parsed)) throw new Error("--session-mcp needs a JSON array of MCP server configs");
	return parsed;
}

function dataDirOf(parsed: Parsed): string {
	return resolve(stringFlag(parsed, "data-dir") ?? defaultDataDir());
}

function printJson(value: unknown): void {
	process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printControl(response: ControlResponse, asJson: boolean): void {
	if (!response.ok) throw new Error(response.error ?? "server refused the request");
	if (asJson) {
		printJson(response);
		return;
	}
	if (typeof response.url === "string") console.log(`url: ${response.url}`);
	if (typeof response.stopped === "object" && response.stopped !== null) {
		console.log(`stopped: ${JSON.stringify(response.stopped)}`);
	}
	if (Array.isArray(response.restartNeeded) && response.restartNeeded.length > 0) {
		console.log(`restart needed: ${response.restartNeeded.join(", ")}`);
	}
	if (typeof response.plugins === "object" && response.plugins !== null) {
		const plugins = response.plugins as {
			readonly loaded?: readonly string[];
			readonly excluded?: readonly { readonly name: string; readonly reason: string }[];
			readonly dirty?: readonly string[];
			readonly switches?: {
				readonly off?: readonly string[];
				readonly on?: readonly string[];
				readonly required?: readonly string[];
				readonly policy?: { readonly required?: readonly string[]; readonly deny?: readonly string[] };
			};
			readonly sources?: Record<
				string,
				{
					readonly source?: {
						readonly kind?: string;
						readonly git?: string;
						readonly ref?: string;
						readonly npm?: string;
						readonly version?: string;
					};
					readonly installedAt?: string;
					readonly updatedAt?: string;
				}
			>;
			readonly drift?: { readonly missing?: readonly string[]; readonly untracked?: readonly string[] };
		};
		console.log(`plugins: ${(plugins.loaded ?? []).join(", ") || "(none)"}`);
		for (const entry of plugins.excluded ?? []) console.log(`  excluded ${entry.name}: ${entry.reason}`);
		if ((plugins.dirty ?? []).length > 0) console.log(`dirty: ${plugins.dirty!.join(", ")}`);
		const switches = plugins.switches;
		if (switches !== undefined) {
			if ((switches.off ?? []).length > 0) console.log(`switched off: ${switches.off!.join(", ")}`);
			if ((switches.on ?? []).length > 0) console.log(`switched on: ${switches.on!.join(", ")}`);
			if ((switches.required ?? []).length > 0) console.log(`required: ${switches.required!.join(", ")}`);
			if ((switches.policy?.deny ?? []).length > 0) console.log(`policy deny: ${switches.policy!.deny!.join(", ")}`);
			if ((switches.policy?.required ?? []).length > 0) {
				console.log(`policy required: ${switches.policy!.required!.join(", ")}`);
			}
		}
		for (const [name, record] of Object.entries(plugins.sources ?? {})) {
			const source = record.source;
			const from =
				source === undefined
					? "unknown"
					: source.kind === "git"
						? `git ${source.git}@${source.ref}`
						: `npm ${source.npm}@${source.version}`;
			const updated = record.updatedAt === undefined ? "" : `, updated ${record.updatedAt}`;
			console.log(`source ${name}: ${from} (installed ${record.installedAt ?? "?"}${updated})`);
		}
		const drift = plugins.drift;
		if (drift !== undefined && ((drift.missing ?? []).length > 0 || (drift.untracked ?? []).length > 0)) {
			console.log(
				`drift: missing=[${(drift.missing ?? []).join(", ")}] untracked=[${(drift.untracked ?? []).join(", ")}]`,
			);
		}
	}
	if (Array.isArray(response.installed)) console.log(`installed: ${response.installed.join(", ")}`);
	if (Array.isArray(response.updates)) {
		const updates = response.updates as {
			readonly name?: string;
			readonly status?: string;
			readonly current?: string;
			readonly latest?: string;
			readonly error?: string;
		}[];
		if (updates.length === 0) console.log("updates: (no locked plugins)");
		for (const entry of updates) {
			if (entry.status === "failed") {
				console.log(`${entry.name ?? "?"}: check failed: ${entry.error ?? "unknown error"}`);
				continue;
			}
			const from = entry.current === undefined ? "?" : entry.current.slice(0, 12);
			const to = entry.latest === undefined ? "?" : entry.latest.slice(0, 12);
			console.log(
				entry.status === "available"
					? `${entry.name ?? "?"}: update available ${from} -> ${to}`
					: `${entry.name ?? "?"}: up to date (${from})`,
			);
		}
	}
	const steps = Array.isArray(response.steps)
		? response.steps
		: typeof response.changes === "object" && response.changes !== null
			? (response.changes as { readonly steps?: unknown }).steps
			: undefined;
	if (Array.isArray(steps)) {
		console.log(`steps: ${steps.length}`);
		for (const step of steps) {
			if (step === null || typeof step !== "object") continue;
			const record = step as { readonly name?: string; readonly hosts?: readonly unknown[] };
			console.log(`  ${record.name ?? "?"}: ${(record.hosts ?? []).length} host(s)`);
		}
	}
	if (response.reach !== undefined) {
		const list = Array.isArray(response.reach) ? response.reach : [response.reach];
		for (const item of list) {
			if (item === null || typeof item !== "object") continue;
			const status = item as {
				readonly id?: string;
				readonly active?: boolean;
				readonly available?: boolean;
				readonly baseUrl?: string;
				readonly detail?: string;
				readonly hint?: string;
			};
			const mark = status.active ? "active" : status.available ? "available" : "unavailable";
			console.log(
				`${status.id ?? "?"}: ${mark}${status.baseUrl !== undefined ? ` ${status.baseUrl}` : ""}${status.detail !== undefined ? ` — ${status.detail}` : ""}`,
			);
			if (status.hint !== undefined && !status.active) console.log(`  hint: ${status.hint}`);
		}
	}
	if (response.stopping === true) console.log("stopping");
	if (
		response.url === undefined &&
		response.steps === undefined &&
		response.stopping !== true &&
		response.reach === undefined &&
		response.updates === undefined &&
		response.plugins === undefined &&
		response.installed === undefined &&
		response.name === undefined
	)
		printJson(response);
}

async function startCommand(parsed: Parsed): Promise<void> {
	const asJson = parsed.flags.has("json");
	const dataDir = dataDirOf(parsed);
	const root = stringFlag(parsed, "root");
	const port = stringFlag(parsed, "port");
	const host = stringFlag(parsed, "host");
	const sessionCwd = stringFlag(parsed, "session-cwd");
	const sessionAgentDir = stringFlag(parsed, "session-agent-dir");
	const sessionModelProvider = stringFlag(parsed, "session-model-provider");
	const sessionModelId = stringFlag(parsed, "session-model-id");
	const sessionMcp = stringFlag(parsed, "session-mcp");
	const session = {
		...(sessionCwd === undefined ? {} : { cwd: resolve(sessionCwd) }),
		...(sessionAgentDir === undefined ? {} : { agentDir: resolve(sessionAgentDir) }),
		...(parsed.flags.has("session-faux") ? { faux: true } : {}),
		...(parsed.flags.has("session-durable") ? { durable: true } : {}),
		...(parsed.flags.has("session-codemode") ? { codemode: true } : {}),
		...(parsed.flags.has("session-auto-resume") ? { autoResume: true } : {}),
		...(sessionMcp === undefined ? {} : { mcpServers: mcpServersFlag(sessionMcp) }),
		...(sessionModelProvider === undefined || sessionModelId === undefined
			? {}
			: { model: { provider: sessionModelProvider, id: sessionModelId } }),
	};
	const platform = await startPlatform({
		dataDir,
		...(root === undefined ? {} : { root }),
		...(port === undefined ? {} : { port: Number(port) }),
		...(host === undefined ? {} : { host }),
		...(Object.keys(session).length === 0 ? {} : { session }),
	});
	const info = platform.info;
	if (asJson) {
		printJson(info);
	} else {
		console.log(`A-Coder platform listening at ${info.url}`);
		console.log(`owner link: ${platform.app.ownerLink()}`);
		console.log(`data: ${info.dataDir}`);
		console.log(`root: ${info.root}`);
		console.log(`control: ${info.socketPath}`);
	}
	const stop = (): void => {
		void platform.close();
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	process.once("SIGHUP", stop);
	await platform.closed;
}

async function controlCommand(parsed: Parsed, command: string): Promise<void> {
	const response = await requestServer(dataDirOf(parsed), { command });
	printControl(response, parsed.flags.has("json"));
}

const PLUGIN_MANIFEST = (name: string, description: string): string =>
	`${JSON.stringify({ name, version: "0.0.1", private: true, type: "module", description }, null, "\t")}\n`;
const PLUGIN_SERVER = `import { defineFacet } from "@earendil-works/a-coder-platform/v1";
import { Http } from "@earendil-works/a-coder-platform/v1/server";

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /health": { public: true, handler: async () => ({ kind: "json", value: { ok: true } }) },
		},
	});
});
`;
const PLUGIN_WORKER = `import { defineFacet } from "@earendil-works/a-coder-platform/v1";

export default defineFacet(() => {});
`;
const PLUGIN_WEB = `import { defineFacet } from "@earendil-works/a-coder-platform/v1/web";

export default defineFacet(() => {});
`;

async function pluginNew(parsed: Parsed): Promise<void> {
	const target = parsed.positional[2];
	if (target === undefined) throw new Error("usage: plugin new <folder> [--name <package-name>]");
	const dir = resolve(target);
	const name = stringFlag(parsed, "name") ?? `@acoder/${basename(dir)}`;
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "package.json"), PLUGIN_MANIFEST(name, `A-Coder plugin ${basename(dir)}`));
	await writeFile(join(dir, "server.ts"), PLUGIN_SERVER);
	await writeFile(join(dir, "worker.ts"), PLUGIN_WORKER);
	await writeFile(join(dir, "web.tsx"), PLUGIN_WEB);
	console.log(`created plugin ${name} in ${dir}`);
}

async function pluginCheck(parsed: Parsed): Promise<void> {
	const target = parsed.positional[2];
	if (target === undefined) throw new Error("usage: plugin check <folder>");
	const dir = resolve(target);
	const raw = await readFile(join(dir, "package.json"), "utf8");
	const manifest: unknown = JSON.parse(raw);
	if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
		throw new Error("package.json must be a JSON object");
	}
	const name = (manifest as { readonly name?: unknown }).name;
	if (typeof name !== "string" || name.length === 0) throw new Error("package.json needs a name");
	if (name.startsWith("pi.") || name.startsWith("earendil.")) {
		throw new Error(`plugin name "${name}" uses a reserved namespace`);
	}
	if (name.length > 128) throw new Error("plugin name is longer than 128 characters");
	const facets: string[] = [];
	for (const [kind, file] of [
		["server", "server.ts"],
		["worker", "worker.ts"],
		["web", "web.tsx"],
		["web", "web.ts"],
	] as const) {
		try {
			await access(join(dir, file));
			if (!facets.includes(kind)) facets.push(kind);
		} catch {
			// absent facet
		}
	}
	if (facets.length === 0) throw new Error("plugin has no facet (expected server.ts, worker.ts or web.tsx)");
	if (parsed.flags.has("json")) printJson({ ok: true, dir, name, facets });
	else console.log(`ok: ${name} (${facets.join(", ")}) in ${dir}`);
}

async function pluginControlCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "list";
	const asJson = parsed.flags.has("json");
	const request = (payload: Record<string, unknown>): Promise<ControlResponse> =>
		requestServer(dataDirOf(parsed), { command: `plugin ${sub}`, ...payload } as { command: string });
	if (sub === "on" || sub === "off") {
		const name = parsed.positional[2];
		if (name === undefined) throw new Error(`usage: plugin ${sub} <name>`);
		printControl(await request({ name }), asJson);
		return;
	}
	if (sub === "link") {
		const folder = parsed.positional[2];
		if (folder === undefined) throw new Error("usage: plugin link <folder> [--name <name>]");
		const payload: Record<string, unknown> = { folder: resolve(folder) };
		const name = stringFlag(parsed, "name");
		if (name !== undefined) payload.name = name;
		printControl(await request(payload), asJson);
		return;
	}
	if (sub === "unlink" || sub === "remove") {
		const name = parsed.positional[2];
		if (name === undefined) throw new Error(`usage: plugin ${sub} <name>`);
		printControl(await request({ name }), asJson);
		return;
	}
	if (sub === "install") {
		const git = stringFlag(parsed, "git");
		const npm = stringFlag(parsed, "npm");
		if (git !== undefined) {
			const ref = stringFlag(parsed, "ref") ?? "main";
			printControl(await request({ source: { kind: "git", git, ref } }), asJson);
			return;
		}
		if (npm !== undefined) {
			const version = stringFlag(parsed, "version") ?? "latest";
			printControl(await request({ source: { kind: "npm", npm, version } }), asJson);
			return;
		}
		throw new Error("usage: plugin install --git <repo> [--ref <ref>] | --npm <package> [--version <version>]");
	}
	if (sub === "update") {
		const name = parsed.positional[2];
		if (name === undefined) {
			throw new Error(
				"usage: plugin update <name> [--git <repo> [--ref <ref>] | --npm <package> [--version <version>]]",
			);
		}
		const payload: Record<string, unknown> = { name };
		const git = stringFlag(parsed, "git");
		const npm = stringFlag(parsed, "npm");
		if (git !== undefined) payload.source = { kind: "git", git, ref: stringFlag(parsed, "ref") ?? "main" };
		else if (npm !== undefined) {
			payload.source = { kind: "npm", npm, version: stringFlag(parsed, "version") ?? "latest" };
		}
		printControl(await request(payload), asJson);
		return;
	}
	if (sub === "updates") {
		const name = parsed.positional[2];
		printControl(await request(name === undefined ? {} : { name }), asJson);
		return;
	}
	if (sub === "rollback") {
		const name = parsed.positional[2];
		if (name === undefined) throw new Error("usage: plugin rollback <name>");
		printControl(await request({ name }), asJson);
		return;
	}
	if (sub === "list") {
		printControl(await request({}), asJson);
		return;
	}
	throw new Error(
		`unknown plugin command: ${sub} (expected list, on, off, link, unlink, remove, install, update, updates, rollback, new or check)`,
	);
}

async function serverFetch(parsed: Parsed, method: string, path: string, body?: unknown): Promise<unknown> {
	const dataDir = dataDirOf(parsed);
	let info: ServerInfo;
	try {
		info = JSON.parse(await readFile(serverInfoPath(dataDir), "utf8")) as ServerInfo;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error(`no server is running for ${dataDir} (no server.json)`);
		}
		throw error;
	}
	const token = (await readFile(info.ownerTokenFile, "utf8")).trim();
	const headers: Record<string, string> = { authorization: `Bearer ${token}` };
	if (body !== undefined) headers["content-type"] = "application/json";
	const response = await fetch(new URL(path, info.url), {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	let parsedBody: unknown = text;
	try {
		parsedBody = JSON.parse(text);
	} catch {
		// plain text answer
	}
	if (!response.ok) {
		const message =
			parsedBody !== null && typeof parsedBody === "object"
				? String((parsedBody as { readonly message?: unknown }).message ?? response.statusText)
				: text || response.statusText;
		throw new Error(`${response.status}: ${message}`);
	}
	return parsedBody;
}

async function thingsCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "list";
	const asJson = parsed.flags.has("json");
	const print = (value: unknown): void => {
		if (asJson) {
			printJson(value);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item !== null && typeof item === "object") {
					const row = item as {
						readonly id?: string;
						readonly kind?: string;
						readonly name?: string;
						readonly parent?: string;
						readonly workspace?: string;
					};
					const detail =
						row.name !== undefined
							? `${row.id ?? "?"}  ${row.kind ?? "?"}  ${row.name}${row.parent ? `  parent=${row.parent}` : ""}${row.workspace ? `  in=${row.workspace}` : ""}`
							: JSON.stringify(item);
					console.log(detail);
				} else console.log(String(item));
			}
			return;
		}
		printJson(value);
	};
	if (sub === "kinds") {
		print(await serverFetch(parsed, "GET", "/api/things/kinds"));
		return;
	}
	if (sub === "list") {
		const parent = stringFlag(parsed, "parent");
		const q = stringFlag(parsed, "q");
		const search: string[] = [];
		if (parsed.flags.has("archived")) search.push("includeArchived=1");
		if (parent !== undefined) search.push(`parent=${encodeURIComponent(parent)}`);
		if (q !== undefined) search.push(`q=${encodeURIComponent(q)}`);
		const suffix = search.length === 0 ? "" : `?${search.join("&")}`;
		print(await serverFetch(parsed, "GET", `/api/things/workspaces${suffix}`));
		return;
	}
	if (sub === "tree") {
		const nodes = await serverFetch(
			parsed,
			"GET",
			`/api/things/tree${parsed.flags.has("archived") ? "?includeArchived=1" : ""}`,
		);
		if (asJson || !Array.isArray(nodes)) {
			print(nodes);
			return;
		}
		const walk = (list: readonly unknown[], depth: number): void => {
			for (const item of list) {
				if (item === null || typeof item !== "object") {
					console.log(String(item));
					continue;
				}
				const node = item as {
					readonly id?: string;
					readonly kind?: string;
					readonly name?: string;
					readonly children?: readonly unknown[];
				};
				const indent = "  ".repeat(depth);
				console.log(`${indent}${node.id ?? "?"}  ${node.kind ?? "?"}  ${node.name ?? ""}`);
				if (Array.isArray(node.children)) walk(node.children, depth + 1);
			}
		};
		walk(nodes, 0);
		return;
	}
	if (sub === "roles") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things roles <workspace-id>");
		const rows = await serverFetch(parsed, "GET", `/api/things/workspaces/${encodeURIComponent(id)}/roles`);
		if (asJson || !Array.isArray(rows)) {
			print(rows);
			return;
		}
		for (const item of rows) {
			if (item !== null && typeof item === "object") {
				const row = item as { readonly at?: string; readonly party?: string; readonly role?: string };
				console.log(`${row.at ?? "?"}  ${row.party ?? "?"}  ${row.role ?? "?"}`);
			} else console.log(String(item));
		}
		return;
	}
	if (sub === "get") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things get <workspace-or-thing-id>");
		try {
			print(await serverFetch(parsed, "GET", `/api/things/workspaces/${encodeURIComponent(id)}`));
		} catch {
			print(await serverFetch(parsed, "GET", `/api/things/things/${encodeURIComponent(id)}`));
		}
		return;
	}
	if (sub === "ticks") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things ticks <workspace-id>");
		print(await serverFetch(parsed, "GET", `/api/things/workspaces/${encodeURIComponent(id)}/ticks`));
		return;
	}
	if (sub === "create-workspace") {
		const kind = stringFlag(parsed, "kind");
		const name = stringFlag(parsed, "name");
		if (kind === undefined || name === undefined) {
			throw new Error(
				"usage: things create-workspace --kind <kind> --name <name> [--parent <id>] [--cwd <dir>] [--private]",
			);
		}
		const parent = stringFlag(parsed, "parent");
		print(
			await serverFetch(parsed, "POST", "/api/things/workspaces", {
				kind,
				name,
				...(parent === undefined ? {} : { parent }),
				private: parsed.flags.has("private"),
				...(stringFlag(parsed, "cwd") === undefined ? {} : { cwd: resolve(stringFlag(parsed, "cwd")!) }),
			}),
		);
		return;
	}
	if (sub === "create-thing") {
		const workspace = stringFlag(parsed, "workspace");
		const kind = stringFlag(parsed, "kind");
		const name = stringFlag(parsed, "name");
		if (workspace === undefined || kind === undefined || name === undefined) {
			throw new Error("usage: things create-thing --workspace <id> --kind <kind> --name <name> [--data <json>]");
		}
		print(
			await serverFetch(parsed, "POST", `/api/things/workspaces/${encodeURIComponent(workspace)}/things`, {
				kind,
				name,
				data: stringFlag(parsed, "data") ?? "{}",
			}),
		);
		return;
	}
	if (sub === "delete-workspace") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things delete-workspace <id>");
		print(await serverFetch(parsed, "DELETE", `/api/things/workspaces/${encodeURIComponent(id)}`));
		return;
	}
	if (sub === "unarchive") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things unarchive <workspace-id>");
		print(
			await serverFetch(parsed, "POST", `/api/things/workspaces/${encodeURIComponent(id)}/archive`, {
				archived: false,
			}),
		);
		return;
	}
	if (sub === "rename-workspace") {
		const id = parsed.positional[2];
		const name = stringFlag(parsed, "name");
		if (id === undefined || name === undefined) {
			throw new Error("usage: things rename-workspace <workspace-id> --name <name>");
		}
		print(await serverFetch(parsed, "PATCH", `/api/things/workspaces/${encodeURIComponent(id)}`, { name }));
		return;
	}
	if (sub === "tool-switches") {
		const id = parsed.positional[2];
		const switches = stringFlag(parsed, "switches");
		if (id === undefined || switches === undefined) {
			throw new Error("usage: things tool-switches <workspace-id> --switches <json object>");
		}
		let parsedSwitches: unknown;
		try {
			parsedSwitches = JSON.parse(switches);
		} catch {
			throw new Error("--switches must be valid JSON");
		}
		if (parsedSwitches === null || typeof parsedSwitches !== "object" || Array.isArray(parsedSwitches)) {
			throw new Error("--switches must be a JSON object");
		}
		const toolSwitches: Record<string, boolean> = {};
		for (const [name, value] of Object.entries(parsedSwitches as Record<string, unknown>)) {
			if (typeof value !== "boolean") throw new Error(`--switches ${name} must be a boolean`);
			toolSwitches[name] = value;
		}
		print(await serverFetch(parsed, "PATCH", `/api/things/workspaces/${encodeURIComponent(id)}`, { toolSwitches }));
		return;
	}
	if (sub === "update-thing") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things update-thing <id> [--name <name>] [--data <json>]");
		const name = stringFlag(parsed, "name");
		const data = stringFlag(parsed, "data");
		print(
			await serverFetch(parsed, "PATCH", `/api/things/things/${encodeURIComponent(id)}`, {
				...(name === undefined ? {} : { name }),
				...(data === undefined ? {} : { data }),
			}),
		);
		return;
	}
	if (sub === "delete-thing") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things delete-thing <id>");
		print(await serverFetch(parsed, "DELETE", `/api/things/things/${encodeURIComponent(id)}`));
		return;
	}
	if (sub === "request-status") {
		const id = parsed.positional[2];
		const status = stringFlag(parsed, "status");
		if (id === undefined || status === undefined) {
			throw new Error("usage: things request-status <id> --status open|accepted|declined");
		}
		print(
			await serverFetch(parsed, "POST", `/api/things/things/${encodeURIComponent(id)}/request-status`, { status }),
		);
		return;
	}
	if (sub === "move-thing") {
		const id = parsed.positional[2];
		const workspace = stringFlag(parsed, "workspace");
		if (id === undefined || workspace === undefined) {
			throw new Error("usage: things move-thing <thing-id> --workspace <workspace-id>");
		}
		print(await serverFetch(parsed, "POST", `/api/things/things/${encodeURIComponent(id)}/move`, { workspace }));
		return;
	}
	if (sub === "set-switch") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things set-switch <thing-id> [--shown true|false]");
		const shown = stringFlag(parsed, "shown");
		if (shown === undefined) {
			print(await serverFetch(parsed, "DELETE", `/api/things/things/${encodeURIComponent(id)}/switch`));
			return;
		}
		if (shown !== "true" && shown !== "false") throw new Error("--shown must be true or false");
		print(
			await serverFetch(parsed, "PUT", `/api/things/things/${encodeURIComponent(id)}/switch`, {
				shown: shown === "true",
			}),
		);
		return;
	}
	if (sub === "switch") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things switch <thing-id>");
		print(await serverFetch(parsed, "GET", `/api/things/things/${encodeURIComponent(id)}/switch`));
		return;
	}
	if (sub === "elevate") {
		const workspace = parsed.positional[2];
		const party = stringFlag(parsed, "party");
		if (workspace === undefined || party === undefined) {
			throw new Error("usage: things elevate <workspace-id> --party <party> [--until <epoch-ms>]");
		}
		const until = stringFlag(parsed, "until");
		if (until !== undefined && !Number.isInteger(Number(until)))
			throw new Error("--until must be epoch milliseconds");
		print(
			await serverFetch(parsed, "POST", `/api/things/workspaces/${encodeURIComponent(workspace)}/elevations`, {
				party,
				...(until === undefined ? {} : { until: Number(until) }),
			}),
		);
		return;
	}
	if (sub === "take-back") {
		const workspace = parsed.positional[2];
		const party = stringFlag(parsed, "party");
		if (workspace === undefined || party === undefined) {
			throw new Error("usage: things take-back <workspace-id> --party <party>");
		}
		print(
			await serverFetch(
				parsed,
				"POST",
				`/api/things/workspaces/${encodeURIComponent(workspace)}/elevations/take-back`,
				{ party },
			),
		);
		return;
	}
	if (sub === "elevations") {
		const workspace = parsed.positional[2];
		if (workspace === undefined) throw new Error("usage: things elevations <workspace-id>");
		print(await serverFetch(parsed, "GET", `/api/things/workspaces/${encodeURIComponent(workspace)}/elevations`));
		return;
	}
	if (sub === "respond") {
		const id = parsed.positional[2];
		const accepted = parsed.flags.has("accept");
		const declined = parsed.flags.has("decline");
		if (id === undefined || accepted === declined) {
			throw new Error("usage: things respond <thing-id> --accept | --decline [--until <epoch-ms>]");
		}
		const until = stringFlag(parsed, "until");
		if (until !== undefined && !Number.isInteger(Number(until)))
			throw new Error("--until must be epoch milliseconds");
		print(
			await serverFetch(parsed, "POST", `/api/things/things/${encodeURIComponent(id)}/respond`, {
				accepted,
				...(until === undefined ? {} : { until: Number(until) }),
			}),
		);
		return;
	}
	if (sub === "mark") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things mark <id>");
		print(await serverFetch(parsed, "POST", `/api/things/${encodeURIComponent(id)}/mark`));
		return;
	}
	if (sub === "unmark") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things unmark <id>");
		print(await serverFetch(parsed, "DELETE", `/api/things/${encodeURIComponent(id)}/mark`));
		return;
	}
	if (sub === "marked") {
		print(await serverFetch(parsed, "GET", "/api/things/marked"));
		return;
	}
	if (sub === "records") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: things records <workspace-or-thing-id>");
		const rows = await serverFetch(parsed, "GET", `/api/things/${encodeURIComponent(id)}/records`);
		if (asJson || !Array.isArray(rows)) {
			print(rows);
			return;
		}
		for (const item of rows) {
			if (item !== null && typeof item === "object") {
				const row = item as {
					readonly party?: string;
					readonly action?: string;
					readonly detail?: string;
					readonly createdAt?: number;
				};
				const detail = row.detail === undefined || row.detail === "" ? "" : `  ${row.detail}`;
				console.log(
					`${new Date(row.createdAt ?? 0).toISOString()}  ${row.party ?? "?"}  ${row.action ?? "?"}${detail}`,
				);
			} else console.log(String(item));
		}
		return;
	}
	if (sub === "add-record") {
		const id = parsed.positional[2];
		const action = stringFlag(parsed, "action");
		if (id === undefined || action === undefined) {
			throw new Error("usage: things add-record <workspace-or-thing-id> --action <action> [--detail <text>]");
		}
		const detail = stringFlag(parsed, "detail");
		print(
			await serverFetch(parsed, "POST", `/api/things/${encodeURIComponent(id)}/records`, {
				action,
				...(detail === undefined ? {} : { detail }),
			}),
		);
		return;
	}
	if (sub === "policy") {
		const rows = await serverFetch(parsed, "GET", "/api/things/kinds/policy");
		if (asJson || !Array.isArray(rows)) {
			print(rows);
			return;
		}
		for (const item of rows) {
			if (item !== null && typeof item === "object") {
				const row = item as { readonly kind?: string; readonly denied?: boolean; readonly locked?: unknown };
				const locked =
					row.locked !== null && typeof row.locked === "object" && Object.keys(row.locked).length > 0
						? `  locked=${JSON.stringify(row.locked)}`
						: "";
				console.log(`${row.kind ?? "?"}  denied=${row.denied === true}${locked}`);
			} else console.log(String(item));
		}
		return;
	}
	if (sub === "set-policy") {
		const kind = parsed.positional[2];
		if (kind === undefined) {
			throw new Error("usage: things set-policy <kind> [--denied true|false] [--locked <json object>]");
		}
		const denied = stringFlag(parsed, "denied");
		const locked = stringFlag(parsed, "locked");
		if (denied === undefined && locked === undefined) {
			throw new Error("set-policy needs --denied true|false and/or --locked <json object>");
		}
		if (denied !== undefined && denied !== "true" && denied !== "false") {
			throw new Error("--denied must be true or false");
		}
		let lockedValue: Record<string, unknown> | undefined;
		if (locked !== undefined) {
			let parsedLocked: unknown;
			try {
				parsedLocked = JSON.parse(locked);
			} catch {
				throw new Error("--locked must be valid JSON");
			}
			if (parsedLocked === null || typeof parsedLocked !== "object" || Array.isArray(parsedLocked)) {
				throw new Error("--locked must be a JSON object");
			}
			lockedValue = parsedLocked as Record<string, unknown>;
		}
		print(
			await serverFetch(parsed, "POST", "/api/things/kinds/policy", {
				kind,
				...(denied === undefined ? {} : { denied: denied === "true" }),
				...(lockedValue === undefined ? {} : { locked: lockedValue }),
			}),
		);
		return;
	}
	throw new Error(
		`unknown things command: ${sub} (expected kinds, list, tree, roles, get, ticks, marked, records, add-record, policy, set-policy, create-workspace, rename-workspace, tool-switches, create-thing, update-thing, delete-thing, move-thing, delete-workspace, unarchive, request-status, respond, set-switch, switch, elevate, take-back, elevations, mark or unmark)`,
	);
}

async function importCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "sessions";
	if (sub === "legacy") {
		const agentDir = resolve(stringFlag(parsed, "agent-dir") ?? join(homedir(), ".a-coder", "cli", "agent"));
		const officeDir = resolve(stringFlag(parsed, "office-dir") ?? join(homedir(), ".a-coder", "cli", "office"));
		const report = await serverFetch(parsed, "POST", "/api/import/legacy", { agentDir, officeDir });
		if (parsed.flags.has("json")) {
			printJson(report);
			return;
		}
		const value = report as {
			readonly backup?: { readonly path?: string; readonly created?: boolean };
			readonly sessions?: { readonly imported?: readonly unknown[]; readonly skipped?: readonly unknown[] };
			readonly cron?: { readonly imported?: number; readonly skipped?: number };
			readonly office?: {
				readonly coworkers?: number;
				readonly huddles?: number;
				readonly errands?: number;
				readonly skipped?: number;
			};
			readonly settings?: { readonly imported?: boolean };
		};
		console.log(
			`backup: ${value.backup?.created === true ? "created" : "already present"} at ${value.backup?.path ?? "unknown"}`,
		);
		console.log(
			`sessions: ${value.sessions?.imported?.length ?? 0} imported, ${value.sessions?.skipped?.length ?? 0} skipped`,
		);
		console.log(`cron: ${value.cron?.imported ?? 0} imported, ${value.cron?.skipped ?? 0} skipped`);
		console.log(
			`office: ${value.office?.coworkers ?? 0} coworkers, ${value.office?.huddles ?? 0} huddles, ${value.office?.errands ?? 0} errands, ${value.office?.skipped ?? 0} skipped`,
		);
		console.log(`settings: ${value.settings?.imported === true ? "imported" : "not imported"}`);
		return;
	}
	if (sub !== "sessions") throw new Error("usage: import sessions|legacy [...]");
	const from = stringFlag(parsed, "from") ?? join(homedir(), ".a-coder", "cli", "agent", "sessions");
	const result = await serverFetch(parsed, "POST", "/api/import/sessions", { from: resolve(from) });
	if (parsed.flags.has("json")) {
		printJson(result);
		return;
	}
	const report = result as {
		readonly imported?: readonly { readonly id: string; readonly cwd?: string }[];
		readonly skipped?: readonly string[];
		readonly errors?: readonly { readonly file: string; readonly error: string }[];
	};
	console.log(`imported: ${report.imported?.length ?? 0}`);
	for (const row of report.imported ?? []) console.log(`  ${row.id}${row.cwd ? `  ${row.cwd}` : ""}`);
	if ((report.skipped?.length ?? 0) > 0) console.log(`skipped (already present): ${report.skipped!.join(", ")}`);
	for (const error of report.errors ?? []) console.log(`error ${error.file}: ${error.error}`);
}

async function sessionCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "list";
	const id = parsed.positional[2];
	const asJson = parsed.flags.has("json");
	if (sub === "list") {
		const workspace = stringFlag(parsed, "workspace");
		const q = stringFlag(parsed, "q");
		const search: string[] = [];
		if (workspace !== undefined) search.push(`workspace=${encodeURIComponent(workspace)}`);
		if (q !== undefined) search.push(`q=${encodeURIComponent(q)}`);
		const suffix = search.length === 0 ? "" : `?${search.join("&")}`;
		const rows = (await serverFetch(parsed, "GET", `/api/sessions${suffix}`)) as {
			readonly id: string;
			readonly name: string;
			readonly cwd: string;
			readonly updatedAt: number;
			readonly messageCount: number;
		}[];
		if (asJson) {
			printJson(rows);
		} else if (rows.length === 0) {
			console.log("(no platform sessions)");
		} else {
			for (const row of rows) {
				console.log(
					`${row.id}  ${row.name}  ${row.messageCount} msg  ${new Date(row.updatedAt).toISOString()}${row.cwd ? `  ${row.cwd}` : ""}`,
				);
			}
		}
		return;
	}
	if (sub === "search") {
		const query = stringFlag(parsed, "q") ?? parsed.positional.slice(2).join(" ");
		if (query.trim() === "") throw new Error("usage: session search <query...>");
		const params = new URLSearchParams({ q: query });
		const limit = stringFlag(parsed, "max");
		if (limit !== undefined) params.set("limit", limit);
		const page = (await serverFetch(parsed, "GET", `/api/search?${params.toString()}`)) as {
			readonly hits?: readonly {
				readonly sessionId?: string;
				readonly line?: number;
				readonly role?: string;
				readonly snippet?: string;
			}[];
			readonly more?: boolean;
		};
		if (asJson) {
			printJson(page);
		} else if ((page.hits ?? []).length === 0) {
			console.log("(no matches)");
		} else {
			for (const hit of page.hits ?? []) {
				console.log(
					`${hit.sessionId ?? "?"}:${hit.line ?? 0}  ${hit.role ?? "?"}  ${(hit.snippet ?? "").replace(/\n/g, " ")}`,
				);
			}
		}
		return;
	}
	if (id === undefined) {
		throw new Error(`usage: session ${sub} <session-id>${sub === "turn" ? " <prompt...>" : ""}`);
	}
	const base = `/api/sessions/${encodeURIComponent(id)}`;
	if (sub === "status") {
		printJson(await serverFetch(parsed, "GET", base));
		return;
	}
	if (sub === "transcript") {
		const rows = (await serverFetch(parsed, "GET", `${base}/transcript`)) as {
			readonly role?: string;
			readonly text?: string;
		}[];
		if (asJson) {
			printJson(rows);
		} else {
			for (const row of rows) console.log(`${row.role ?? "?"}: ${row.text ?? ""}`);
		}
		return;
	}
	if (sub === "turn") {
		const prompt = parsed.positional.slice(3).join(" ");
		if (prompt.trim() === "") throw new Error("usage: session turn <session-id> <prompt...>");
		const result = (await serverFetch(parsed, "POST", `${base}/turn`, { prompt })) as {
			readonly reply?: string;
		};
		if (asJson) printJson(result);
		else console.log(result.reply ?? "");
		return;
	}
	if (sub === "resume") {
		const result = (await serverFetch(parsed, "POST", `${base}/resume`, {})) as {
			readonly resumed?: boolean;
			readonly reply?: string;
		};
		if (asJson) printJson(result);
		else if (result.resumed === true) console.log(result.reply ?? "");
		else console.log("(nothing to resume)");
		return;
	}
	if (sub === "entries") {
		const rawMax = stringFlag(parsed, "max");
		const max = rawMax === undefined ? undefined : Number.parseInt(rawMax, 10);
		const query = max === undefined ? "" : `?max=${encodeURIComponent(String(max))}`;
		const page = (await serverFetch(parsed, "GET", `${base}/entries${query}`)) as {
			readonly items?: readonly { readonly id?: string; readonly kind?: string; readonly text?: string }[];
			readonly more?: boolean;
		};
		if (asJson) {
			printJson(page);
		} else {
			for (const row of page.items ?? []) console.log(`${row.kind ?? "?"}  ${(row.text ?? "").replace(/\n/g, " ")}`);
		}
		return;
	}
	if (sub === "info") {
		printJson(await serverFetch(parsed, "GET", `${base}/info`));
		return;
	}
	if (sub === "read") {
		const rawAt = stringFlag(parsed, "at");
		const body = rawAt === undefined ? {} : { at: Number.parseInt(rawAt, 10) };
		printJson(await serverFetch(parsed, "POST", `${base}/read`, body));
		return;
	}
	if (sub === "compact") {
		const instructions = parsed.positional.slice(3).join(" ");
		printJson(
			await serverFetch(parsed, "POST", `${base}/compact`, instructions.trim() === "" ? {} : { instructions }),
		);
		return;
	}
	if (sub === "cancel-compaction") {
		printJson(await serverFetch(parsed, "POST", `${base}/cancel-compaction`, {}));
		return;
	}
	if (sub === "deliver") {
		const prompt = parsed.positional.slice(3).join(" ");
		if (prompt.trim() === "")
			throw new Error("usage: session deliver <session-id> [--mode steer|followUp|reject] <prompt...>");
		const mode = stringFlag(parsed, "mode") ?? "followUp";
		if (mode !== "steer" && mode !== "followUp" && mode !== "reject") {
			throw new Error("mode must be steer, followUp or reject");
		}
		printJson(await serverFetch(parsed, "POST", `${base}/deliver`, { prompt, mode }));
		return;
	}
	if (sub === "rename") {
		const name = parsed.positional.slice(3).join(" ").trim();
		if (name === "") throw new Error("usage: session rename <session-id> <name...>");
		printJson(await serverFetch(parsed, "POST", `${base}/rename`, { name }));
		return;
	}
	if (sub === "delete" || sub === "remove") {
		printJson(await serverFetch(parsed, "DELETE", base));
		return;
	}
	if (sub === "abort" || sub === "cancel") {
		printJson(await serverFetch(parsed, "POST", `${base}/${sub}`, {}));
		return;
	}
	throw new Error(
		`unknown session command: ${sub} (expected list, search, status, transcript, entries, info, read, compact, cancel-compaction, turn, deliver, resume, rename, delete, abort or cancel)`,
	);
}

async function reachCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "status";
	const asJson = parsed.flags.has("json");
	if (sub === "status") {
		const response = await requestServer(dataDirOf(parsed), { command: "reach status" });
		printControl(response, asJson);
		return;
	}
	const provider = parsed.positional[2];
	if (provider !== "tailscale" && provider !== "cloudflare") {
		throw new Error(
			"usage: reach on|off tailscale|cloudflare [--mode serve|funnel|--token <token>|--hostname <host>|--quick]",
		);
	}
	if (sub === "on") {
		const request: Record<string, unknown> = { command: "reach on", provider };
		const mode = stringFlag(parsed, "mode");
		if (mode === "serve" || mode === "funnel") request.mode = mode;
		if (parsed.flags.has("funnel")) request.mode = "funnel";
		const token = stringFlag(parsed, "token") ?? process.env.ACODER_CLOUDFLARE_TUNNEL_TOKEN;
		if (token !== undefined) request.token = token;
		const hostname = stringFlag(parsed, "hostname");
		if (hostname !== undefined) request.hostname = hostname;
		if (parsed.flags.has("quick")) request.quick = true;
		const response = await requestServer(dataDirOf(parsed), request as { command: string });
		printControl(response, asJson);
		return;
	}
	if (sub === "off") {
		const response = await requestServer(dataDirOf(parsed), { command: "reach off", provider });
		printControl(response, asJson);
		return;
	}
	throw new Error(`unknown reach command: ${sub} (expected status, on or off)`);
}

async function documentsCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "list";
	const print = (value: unknown): void => printJson(value);
	if (sub === "list") {
		const workspace = stringFlag(parsed, "workspace");
		const suffix = workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`;
		print(await serverFetch(parsed, "GET", `/api/documents${suffix}`));
		return;
	}
	if (sub === "create") {
		const workspace = stringFlag(parsed, "workspace");
		const name = stringFlag(parsed, "name");
		if (workspace === undefined || name === undefined) {
			throw new Error("usage: documents create --workspace <id> --name <name> [--text <markdown> | --file <path>]");
		}
		const file = stringFlag(parsed, "file");
		const text = file !== undefined ? await readFile(resolve(file), "utf8") : (stringFlag(parsed, "text") ?? "");
		print(await serverFetch(parsed, "POST", "/api/documents", { workspace, name, text }));
		return;
	}
	if (sub === "get" || sub === "delete" || sub === "comments") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error(`usage: documents ${sub} <document-id>`);
		if (sub === "delete") print(await serverFetch(parsed, "DELETE", `/api/documents/${encodeURIComponent(id)}`));
		else if (sub === "comments")
			print(await serverFetch(parsed, "GET", `/api/documents/${encodeURIComponent(id)}/comments`));
		else print(await serverFetch(parsed, "GET", `/api/documents/${encodeURIComponent(id)}`));
		return;
	}
	if (sub === "update") {
		const id = parsed.positional[2];
		if (id === undefined)
			throw new Error(
				"usage: documents update <id> [--name <name>] [--text <markdown> | --file <path> | --edits <json>] [--base-revision <n>]",
			);
		const body: Record<string, unknown> = {};
		const name = stringFlag(parsed, "name");
		if (name !== undefined) body.name = name;
		const file = stringFlag(parsed, "file");
		const inline = stringFlag(parsed, "text");
		if (file !== undefined) body.text = await readFile(resolve(file), "utf8");
		else if (inline !== undefined) body.text = inline;
		const rawEdits = stringFlag(parsed, "edits");
		if (rawEdits !== undefined) {
			try {
				body.edits = JSON.parse(rawEdits);
			} catch (error) {
				throw new Error(`--edits needs JSON: ${(error as Error).message}`);
			}
		}
		const baseRevision = stringFlag(parsed, "base-revision");
		if (baseRevision !== undefined) {
			if (!/^\d+$/.test(baseRevision)) throw new Error("--base-revision must be a non-negative integer");
			body.baseRevision = Number(baseRevision);
		}
		print(await serverFetch(parsed, "PUT", `/api/documents/${encodeURIComponent(id)}`, body));
		return;
	}
	if (sub === "comment") {
		const id = parsed.positional[2];
		const bodyText = stringFlag(parsed, "body");
		if (id === undefined || bodyText === undefined)
			throw new Error("usage: documents comment <id> --body <text> [--anchor <text>] [--author <name>]");
		print(
			await serverFetch(parsed, "POST", `/api/documents/${encodeURIComponent(id)}/comments`, {
				body: bodyText,
				...(stringFlag(parsed, "anchor") === undefined ? {} : { anchor: stringFlag(parsed, "anchor") }),
				...(stringFlag(parsed, "author") === undefined ? {} : { author: stringFlag(parsed, "author") }),
			}),
		);
		return;
	}
	if (sub === "resolve") {
		const id = parsed.positional[2];
		const commentId = parsed.positional[3];
		const resolvedFlag = stringFlag(parsed, "resolved");
		if (id === undefined || commentId === undefined)
			throw new Error("usage: documents resolve <id> <comment-id> [--resolved true|false]");
		print(
			await serverFetch(
				parsed,
				"PATCH",
				`/api/documents/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
				{
					resolved: resolvedFlag === undefined ? true : resolvedFlag === "true",
				},
			),
		);
		return;
	}
	if (sub === "presence") {
		const id = parsed.positional[2];
		if (id === undefined)
			throw new Error("usage: documents presence <id> [--client <id> --name <name> --cursor <json>]");
		const client = stringFlag(parsed, "client");
		if (client === undefined) {
			print(await serverFetch(parsed, "GET", `/api/documents/${encodeURIComponent(id)}/presence`));
			return;
		}
		const rawCursor = stringFlag(parsed, "cursor");
		let cursor: unknown = null;
		if (rawCursor !== undefined) {
			try {
				cursor = JSON.parse(rawCursor);
			} catch (error) {
				throw new Error(`--cursor needs JSON: ${(error as Error).message}`);
			}
		}
		print(
			await serverFetch(parsed, "POST", `/api/documents/${encodeURIComponent(id)}/presence`, {
				client,
				...(stringFlag(parsed, "name") === undefined ? {} : { name: stringFlag(parsed, "name") }),
				cursor,
			}),
		);
		return;
	}
	throw new Error(`unknown documents command: ${sub}`);
}

async function canvasesCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "list";
	if (sub === "list") {
		const workspace = stringFlag(parsed, "workspace");
		const suffix = workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`;
		printJson(await serverFetch(parsed, "GET", `/api/canvases${suffix}`));
		return;
	}
	if (sub === "create") {
		const workspace = stringFlag(parsed, "workspace");
		const name = stringFlag(parsed, "name");
		if (workspace === undefined || name === undefined)
			throw new Error("usage: canvases create --workspace <id> --name <name> [--state <json> | --file <path>]");
		const file = stringFlag(parsed, "file");
		const raw = file !== undefined ? await readFile(resolve(file), "utf8") : stringFlag(parsed, "state");
		let state: unknown;
		if (raw !== undefined) {
			try {
				state = JSON.parse(raw);
			} catch (error) {
				throw new Error(`state needs JSON: ${(error as Error).message}`);
			}
		}
		printJson(
			await serverFetch(parsed, "POST", "/api/canvases", {
				workspace,
				name,
				...(state === undefined ? {} : { state }),
			}),
		);
		return;
	}
	if (sub === "get" || sub === "delete") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error(`usage: canvases ${sub} <canvas-id>`);
		if (sub === "delete") printJson(await serverFetch(parsed, "DELETE", `/api/canvases/${encodeURIComponent(id)}`));
		else printJson(await serverFetch(parsed, "GET", `/api/canvases/${encodeURIComponent(id)}`));
		return;
	}
	if (sub === "update") {
		const id = parsed.positional[2];
		if (id === undefined)
			throw new Error(
				"usage: canvases update <id> [--name <name>] [--state <json> | --file <path> | --ops <json>] [--base-revision <n>]",
			);
		const body: Record<string, unknown> = {};
		const name = stringFlag(parsed, "name");
		if (name !== undefined) body.name = name;
		const file = stringFlag(parsed, "file");
		const rawState = file !== undefined ? await readFile(resolve(file), "utf8") : stringFlag(parsed, "state");
		if (rawState !== undefined) {
			try {
				body.state = JSON.parse(rawState);
			} catch (error) {
				throw new Error(`state needs JSON: ${(error as Error).message}`);
			}
		}
		const rawOps = stringFlag(parsed, "ops");
		if (rawOps !== undefined) {
			try {
				body.ops = JSON.parse(rawOps);
			} catch (error) {
				throw new Error(`--ops needs JSON: ${(error as Error).message}`);
			}
		}
		const baseRevision = stringFlag(parsed, "base-revision");
		if (baseRevision !== undefined) {
			if (!/^\d+$/.test(baseRevision)) throw new Error("--base-revision must be a non-negative integer");
			body.baseRevision = Number(baseRevision);
		}
		printJson(await serverFetch(parsed, "PUT", `/api/canvases/${encodeURIComponent(id)}`, body));
		return;
	}
	if (sub === "presence") {
		const id = parsed.positional[2];
		if (id === undefined)
			throw new Error("usage: canvases presence <id> [--client <id> --name <name> --cursor <json>]");
		const client = stringFlag(parsed, "client");
		if (client === undefined) {
			printJson(await serverFetch(parsed, "GET", `/api/canvases/${encodeURIComponent(id)}/presence`));
			return;
		}
		const rawCursor = stringFlag(parsed, "cursor");
		let cursor: unknown = null;
		if (rawCursor !== undefined) {
			try {
				cursor = JSON.parse(rawCursor);
			} catch (error) {
				throw new Error(`--cursor needs JSON: ${(error as Error).message}`);
			}
		}
		printJson(
			await serverFetch(parsed, "POST", `/api/canvases/${encodeURIComponent(id)}/presence`, {
				client,
				...(stringFlag(parsed, "name") === undefined ? {} : { name: stringFlag(parsed, "name") }),
				cursor,
			}),
		);
		return;
	}
	throw new Error(`unknown canvases command: ${sub}`);
}

async function widgetsCommand(parsed: Parsed): Promise<void> {
	const sub = parsed.positional[1] ?? "list";
	const asJson = parsed.flags.has("json");
	const print = (value: unknown): void => {
		if (asJson) {
			printJson(value);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				if (item !== null && typeof item === "object") {
					const row = item as {
						readonly id?: string;
						readonly name?: string;
						readonly version?: number;
						readonly currentVersion?: number;
						readonly writtenAt?: number;
						readonly workspace?: string;
					};
					if (row.id !== undefined) {
						console.log(
							`${row.id}  ${row.name ?? ""}  v${row.currentVersion ?? row.version ?? "?"}${row.workspace ? `  in=${row.workspace}` : ""}`,
						);
					} else if (row.version !== undefined)
						console.log(`v${row.version}  ${new Date(row.writtenAt ?? 0).toISOString()}`);
					else console.log(JSON.stringify(item));
				} else console.log(String(item));
			}
			return;
		}
		printJson(value);
	};
	if (sub === "list") {
		const workspace = stringFlag(parsed, "workspace");
		const suffix = workspace === undefined ? "" : `?workspace=${encodeURIComponent(workspace)}`;
		print(await serverFetch(parsed, "GET", `/api/widgets${suffix}`));
		return;
	}
	if (sub === "create") {
		const workspace = stringFlag(parsed, "workspace");
		const name = stringFlag(parsed, "name");
		const file = stringFlag(parsed, "file");
		const inlineHtml = stringFlag(parsed, "html");
		if (workspace === undefined || name === undefined) {
			throw new Error("usage: widgets create --workspace <id> --name <name> (--html <html> | --file <path>)");
		}
		if (file === undefined && inlineHtml === undefined) {
			throw new Error("usage: widgets create --workspace <id> --name <name> (--html <html> | --file <path>)");
		}
		const html = file !== undefined ? await readFile(resolve(file), "utf8") : inlineHtml!;
		print(await serverFetch(parsed, "POST", "/api/widgets", { workspace, name, html }));
		return;
	}
	if (sub === "get" || sub === "versions" || sub === "state" || sub === "errors" || sub === "frame") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error(`usage: widgets ${sub} <widget-id> [--version <n>]`);
		const version = stringFlag(parsed, "version");
		if (sub === "versions") {
			print(await serverFetch(parsed, "GET", `/api/widgets/${encodeURIComponent(id)}/versions`));
			return;
		}
		if (sub === "state") {
			print(await serverFetch(parsed, "GET", `/api/widgets/${encodeURIComponent(id)}/state`));
			return;
		}
		if (sub === "errors") {
			print(await serverFetch(parsed, "GET", `/api/widgets/${encodeURIComponent(id)}/errors`));
			return;
		}
		const suffix = version === undefined ? "" : `?version=${encodeURIComponent(version)}`;
		const path =
			sub === "get"
				? `/api/widgets/${encodeURIComponent(id)}${suffix}`
				: `/api/widgets/${encodeURIComponent(id)}/frame${suffix}`;
		const result = (await serverFetch(parsed, "GET", path)) as { readonly html?: string };
		if (!asJson && sub === "frame" && typeof result.html === "string") {
			process.stdout.write(result.html);
			return;
		}
		print(result);
		return;
	}
	if (sub === "version") {
		const id = parsed.positional[2];
		const version = parsed.positional[3];
		if (id === undefined || version === undefined) throw new Error("usage: widgets version <widget-id> <version>");
		print(
			await serverFetch(
				parsed,
				"GET",
				`/api/widgets/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`,
			),
		);
		return;
	}
	if (sub === "update") {
		const id = parsed.positional[2];
		if (id === undefined)
			throw new Error(
				"usage: widgets update <widget-id> [--name <name>] [--html <html> | --file <path> | --edits <json>]",
			);
		const body: Record<string, unknown> = {};
		const name = stringFlag(parsed, "name");
		if (name !== undefined) body.name = name;
		const file = stringFlag(parsed, "file");
		const inlineHtml = stringFlag(parsed, "html");
		if (file !== undefined) body.html = await readFile(resolve(file), "utf8");
		else if (inlineHtml !== undefined) body.html = inlineHtml;
		const rawEdits = stringFlag(parsed, "edits");
		if (rawEdits !== undefined) {
			let parsedEdits: unknown;
			try {
				parsedEdits = JSON.parse(rawEdits);
			} catch (error) {
				throw new Error(`--edits needs JSON: ${(error as Error).message}`);
			}
			body.edits = parsedEdits;
		}
		print(await serverFetch(parsed, "PUT", `/api/widgets/${encodeURIComponent(id)}`, body));
		return;
	}
	if (sub === "delete") {
		const id = parsed.positional[2];
		if (id === undefined) throw new Error("usage: widgets delete <widget-id>");
		print(await serverFetch(parsed, "DELETE", `/api/widgets/${encodeURIComponent(id)}`));
		return;
	}
	if (sub === "change-state") {
		const id = parsed.positional[2];
		const rawOps = stringFlag(parsed, "ops");
		if (id === undefined || rawOps === undefined)
			throw new Error("usage: widgets change-state <widget-id> --ops <json array>");
		let ops: unknown;
		try {
			ops = JSON.parse(rawOps);
		} catch (error) {
			throw new Error(`--ops needs JSON: ${(error as Error).message}`);
		}
		print(await serverFetch(parsed, "POST", `/api/widgets/${encodeURIComponent(id)}/state`, { ops }));
		return;
	}
	if (sub === "report-error") {
		const id = parsed.positional[2];
		const text = stringFlag(parsed, "text");
		if (id === undefined || text === undefined) {
			throw new Error(
				"usage: widgets report-error <widget-id> --text <text> [--kind console|uncaught|blocked] [--version <n>]",
			);
		}
		const version = stringFlag(parsed, "version");
		print(
			await serverFetch(parsed, "POST", `/api/widgets/${encodeURIComponent(id)}/errors`, {
				text,
				...(stringFlag(parsed, "kind") === undefined ? {} : { kind: stringFlag(parsed, "kind") }),
				...(version === undefined || !/^\d+$/.test(version) ? {} : { version: Number(version) }),
			}),
		);
		return;
	}
	throw new Error(
		`unknown widgets command: ${sub} (expected list, create, get, update, delete, versions, version, frame, state, change-state, errors or report-error)`,
	);
}

function printHelp(): void {
	console.log(`a-coder-platform — A-Coder platform server and plugin commands

Usage:
  a-coder-platform [start] [--data-dir <dir>] [--root <plugins-dir>] [--port <port>]
                   [--session-cwd <dir>] [--session-agent-dir <dir>] [--session-faux] [--session-durable] [--session-codemode] [--session-auto-resume] [--session-model-provider <provider>] [--session-model-id <id>] [--session-mcp <json>] [--json]
  a-coder-platform status [--data-dir <dir>] [--json]
  a-coder-platform stop [--data-dir <dir>]
  a-coder-platform apply [--data-dir <dir>] [--json]
  a-coder-platform extension list|on|off|link|unlink|remove|install|update|updates|rollback <name> (alias: plugin)
  a-coder-platform plugin list [--data-dir <dir>] [--json]
  a-coder-platform plugin on|off <name> [--data-dir <dir>] [--json]
  a-coder-platform plugin link <folder> [--name <name>]
  a-coder-platform plugin unlink <name>
  a-coder-platform plugin remove <name>
  a-coder-platform plugin install --git <repo> [--ref <ref>] | --npm <package> [--version <version>]
  a-coder-platform plugin update <name> [--git <repo> [--ref <ref>] | --npm <package> [--version <version>]]
  a-coder-platform plugin updates [name] [--json]
  a-coder-platform plugin rollback <name>
  a-coder-platform plugin new <folder> [--name <package-name>]
  a-coder-platform plugin check <folder> [--json]
  a-coder-platform plugin sign <folder> --key <private-key.pem> --key-id <id>
  a-coder-platform plugin verify <folder> [--config-dir <dir>] [--json]
  a-coder-platform import sessions [--from <sessions-dir>] [--json]
  a-coder-platform import legacy [--agent-dir <dir>] [--office-dir <dir>] [--json]
  a-coder-platform session list [--workspace <id>] [--q <text>] [--json]
  a-coder-platform session list|search|status|transcript|entries|info|read|compact|cancel-compaction|turn|deliver|resume|rename|delete|abort|cancel <id> [--json] [--max N] [--at MS] [--mode steer|followUp|reject]
  a-coder-platform things kinds|list|tree|roles|get|ticks|marked|records|policy|create-workspace|rename-workspace|tool-switches|create-thing|update-thing|delete-thing|move-thing|delete-workspace|unarchive|request-status|respond|set-switch|switch|elevate|take-back|elevations|mark|unmark|add-record|set-policy [--json]
  a-coder-platform things list|tree [--archived]   include archived workspaces
  a-coder-platform things set-switch <thing-id> [--shown true|false]   omit --shown to reset a thing to the shown default
  a-coder-platform things records <id>   the target's activity log, oldest first; add-record <id> --action <action> [--detail <text>] appends a line
  a-coder-platform things set-policy <kind> [--denied true|false] [--locked <json object>]   replaces the kind's policy row (omitted fields reset)
  a-coder-platform things tool-switches <workspace-id> --switches <json object>               replaces the workspace's per-family tool switches (e.g. {"tasks":false})
  a-coder-platform documents list|create|get|update|delete|comments|comment|resolve|presence [--json]
  a-coder-platform canvases list|create|get|update|delete|presence [--json]
  a-coder-platform widgets list [--workspace <id>] [--json]
  a-coder-platform widgets create --workspace <id> --name <name> (--html <html> | --file <path>) [--json]
  a-coder-platform widgets get|versions|frame|state|errors <id> [--version <n>] [--json]
  a-coder-platform widgets update <id> [--name <name>] [--html <html> | --file <path> | --edits <json>] [--json]
  a-coder-platform widgets delete <id>
  a-coder-platform widgets version <id> <version> [--json]
  a-coder-platform widgets change-state <id> --ops <json array> [--json]
  a-coder-platform widgets report-error <id> --text <text> [--kind console|uncaught|blocked] [--version <n>] [--json]
  a-coder-platform roam|reach status [--json]
  a-coder-platform reach on tailscale [--mode serve|funnel]
  a-coder-platform reach on cloudflare [--quick | --token <token> --hostname <host>]
  a-coder-platform reach off tailscale|cloudflare
  a-coder-platform paths

Environment:
  ACODER_DATA_DIR    data directory (default ~/.local/share/a-coder)
  ACODER_CONFIG_DIR  config directory (default ~/.config/a-coder)`);
}

async function main(argv: readonly string[]): Promise<void> {
	const parsed = parseArgs(argv);
	if (parsed.flags.has("help") || parsed.positional.includes("-h")) {
		printHelp();
		return;
	}
	const command = parsed.positional[0] ?? "start";
	switch (command === "extension" ? "plugin" : command) {
		case "start":
		case "server":
			await startCommand(parsed);
			return;
		case "status":
			await controlCommand(parsed, "status");
			return;
		case "stop":
			await controlCommand(parsed, "stop");
			return;
		case "apply":
			await controlCommand(parsed, "apply");
			return;
		case "plugin": {
			const sub = parsed.positional[1];
			if (sub === "new") {
				await pluginNew(parsed);
				return;
			}
			if (sub === "check") {
				await pluginCheck(parsed);
				return;
			}
			if (sub === "sign") {
				const folder = parsed.positional[2];
				const key = stringFlag(parsed, "key");
				const keyId = stringFlag(parsed, "key-id");
				if (folder === undefined || key === undefined || keyId === undefined) {
					throw new Error("usage: plugin sign <folder> --key <private-key.pem> --key-id <id>");
				}
				const signature = await signPluginFolder(resolve(folder), await readFile(resolve(key), "utf8"), keyId);
				printJson(signature);
				return;
			}
			if (sub === "verify") {
				const folder = parsed.positional[2];
				if (folder === undefined) throw new Error("usage: plugin verify <folder> [--config-dir <dir>] [--json]");
				const configDir = resolve(stringFlag(parsed, "config-dir") ?? defaultConfigDir());
				const result = await verifyPluginFolder(resolve(folder), await loadPluginTrust(configDir));
				printJson(result);
				if (!result.trusted) process.exitCode = 1;
				return;
			}
			await pluginControlCommand(parsed);
			return;
		}
		case "reach":
		case "roam":
			await reachCommand(parsed);
			return;
		case "things":
			await thingsCommand(parsed);
			return;
		case "widgets":
			await widgetsCommand(parsed);
			return;
		case "documents":
			await documentsCommand(parsed);
			return;
		case "canvases":
			await canvasesCommand(parsed);
			return;
		case "session":
		case "sessions":
			await sessionCommand(parsed);
			return;
		case "import":
			await importCommand(parsed);
			return;
		case "paths":
			printJson({ dataDir: defaultDataDir(), configDir: defaultConfigDir() });
			return;
		case "help":
		case "--help":
		case "-h":
			printHelp();
			return;
		default:
			throw new Error(`unknown command: ${command} (run with --help)`);
	}
}

/** Runs the platform CLI and returns the exit code (used by `a-coder-platform` and `a-coder server`). */
export async function runPlatformCli(argv: readonly string[]): Promise<number> {
	try {
		await main(argv);
		return typeof process.exitCode === "number" ? process.exitCode : 0;
	} catch (error: unknown) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
}
