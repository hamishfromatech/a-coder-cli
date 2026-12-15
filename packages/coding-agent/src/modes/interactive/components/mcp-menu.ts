/**
 * Interactive MCP manager for the TUI.
 *
 * The `/mcp` command used to print a status table and point at three slash
 * commands. This is the menu version: servers, their state, and every action a
 * user needs (connect, sign in, tools, enable, edit, remove) without hand-editing
 * settings.json. The add/edit form covers the common transports; args, env and
 * headers stay in the settings file because a multi-line JSON editor in a
 * one-line TUI prompt is worse than opening the file.
 */

import {
	Container,
	Input,
	type SelectItem,
	SelectList,
	type SelectListLayoutOptions,
	Spacer,
	Text,
} from "@earendil-works/pi-tui";
import type { ToolInfo } from "../../../core/extensions/types.ts";
import { getMcpAppCatalog, type McpAppCatalogEntry } from "../../../core/mcp/builtin-app-servers.ts";
import { getBusinessMcpCatalog } from "../../../core/mcp/builtin-business-servers.ts";
import { firstClassToolPrefix } from "../../../core/mcp/inline-extension.ts";
import type { McpServerState } from "../../../core/mcp/status-store.ts";
import type { McpServerConfig } from "../../../core/mcp/types.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

export type McpServerScope = "global" | "project";
export type McpServerWithSource = McpServerConfig & { source?: McpServerScope };

export interface McpMenuServer {
	config: McpServerWithSource;
	state?: McpServerState;
	/** Registered tools for this server (may be 0 while disabled). */
	toolCount: number;
	/** "signed-in" / "client-registered" / "none", for HTTP(S) servers. */
	credentialState: "signed-in" | "client-registered" | "none";
}

export interface McpMenuCallbacks {
	onOpenServer: (server: McpMenuServer) => void;
	onAdd: () => void;
	onCatalog: () => void;
	onSettings: () => void;
	onReconnectAll: () => void;
	onCancel: () => void;
}

export type McpServerAction =
	| "reconnect"
	| "signin"
	| "signout"
	| "tools"
	| "enable"
	| "disable"
	| "edit"
	| "remove"
	| "back";

const LIST_LAYOUT: SelectListLayoutOptions = { minPrimaryColumnWidth: 18, maxPrimaryColumnWidth: 46 };

function isHttp(server: McpServerConfig): boolean {
	return server.transport === "http" || server.transport === "sse";
}

function statusIcon(server: McpMenuServer): string {
	if (server.config.disabled) return theme.fg("dim", "⊘");
	const state = server.state;
	if (!state) return theme.fg("dim", "·");
	if (state.authRequired) return theme.fg("warning", "🔑");
	switch (state.status) {
		case "ok":
			return theme.fg("success", "✓");
		case "connecting":
			return theme.fg("dim", "…");
		case "error":
			return theme.fg("warning", "⚠");
		default:
			return theme.fg("dim", "⊘");
	}
}

function transportLabel(server: McpServerConfig): string {
	if (!isHttp(server)) {
		const args = server.args?.length ? ` ${server.args.join(" ")}` : "";
		return `stdio · ${server.commandOrUrl}${args}`;
	}
	return `${server.transport} · ${server.commandOrUrl}`;
}

function statusLabel(server: McpMenuServer): string {
	if (server.config.disabled) return "disabled";
	const state = server.state;
	if (state?.authRequired) return "sign-in required";
	if (state?.status === "error") return state.error ? truncate(state.error, 70) : "error";
	if (state?.status === "connecting") return "connecting…";
	if (state?.status === "ok") return `${state.toolCount ?? server.toolCount} tools`;
	return server.toolCount > 0 ? `${server.toolCount} tools` : "not connected";
}

function sourceTag(server: McpServerWithSource): string {
	return server.source === "project" ? "project" : "";
}

function truncate(text: string, max: number): string {
	const single = text.replace(/\s+/g, " ").trim();
	return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

function summaryLine(server: McpMenuServer): string {
	const parts = [transportLabel(server.config)];
	const source = sourceTag(server.config);
	if (source) parts.push(source);
	if (isHttp(server.config) && server.config.oauth) {
		parts.push(server.credentialState === "signed-in" ? "oauth signed in" : "oauth");
	}
	return `${parts.join(" · ")} · ${statusLabel(server)}`;
}

// ============================================================================
// Main menu
// ============================================================================

export class McpMenuComponent extends Container {
	private readonly list: SelectList;

	constructor(servers: McpMenuServer[], callbacks: McpMenuCallbacks) {
		super();

		const connected = servers.filter((server) => server.state?.status === "ok" && !server.config.disabled).length;
		const disabled = servers.filter((server) => server.config.disabled).length;
		const problems = servers.filter(
			(server) => !server.config.disabled && (server.state?.status === "error" || server.state?.authRequired),
		).length;

		this.addChild(new DynamicBorder());
		this.addChild(
			new Text(
				`${theme.bold("MCP servers")}  ${theme.fg("dim", `${servers.length} configured · ${connected} connected · ${disabled} disabled · ${problems} need attention`)}`,
				1,
				0,
			),
		);
		this.addChild(new Text(theme.fg("dim", "Tools from these servers become mcp__<server>__<tool>."), 1, 0));
		this.addChild(new Spacer(1));

		const items: SelectItem[] = [];
		for (const server of servers) {
			items.push({
				value: `server:${server.config.name}`,
				label: `${statusIcon(server)} ${server.config.name}${server.config.source === "project" ? theme.fg("dim", " (project)") : ""}`,
				description: summaryLine(server),
			});
		}
		if (servers.length === 0) {
			items.push({
				value: "empty",
				label: "No MCP servers configured",
				description: "Add one below, pick an app integration, or edit settings.json",
			});
		}
		items.push(
			{ value: "add", label: "＋ Add server…", description: "Name, transport, command or URL" },
			{
				value: "catalog",
				label: "▤ App integrations…",
				description: "Blender, Unity, Unreal, Godot, Figma, Roblox, business tools",
			},
			{
				value: "reconnect-all",
				label: "⟳ Reconnect all",
				description: "Retry every enabled server that is not connected",
			},
			{
				value: "settings",
				label: "⚙ Open settings.json",
				description: "Full configuration, including args, env and headers",
			},
		);

		this.list = new SelectList(items, Math.min(items.length, 18), getSelectListTheme(), LIST_LAYOUT);
		this.list.onSelect = (item) => {
			if (item.value.startsWith("server:")) {
				const name = item.value.slice("server:".length);
				const server = servers.find((entry) => entry.config.name === name);
				if (server) callbacks.onOpenServer(server);
				return;
			}
			switch (item.value) {
				case "add":
					callbacks.onAdd();
					return;
				case "catalog":
					callbacks.onCatalog();
					return;
				case "reconnect-all":
					callbacks.onReconnectAll();
					return;
				case "settings":
					callbacks.onSettings();
					return;
			}
		};
		this.list.onCancel = () => callbacks.onCancel();

		this.addChild(this.list);
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("dim", "↑↓ move · enter select · esc close"), 1, 0));
		this.addChild(new DynamicBorder());
	}

	handleInput(keyData: string): void {
		this.list.handleInput(keyData);
	}
}

// ============================================================================
// One server
// ============================================================================

export class McpServerMenuComponent extends Container {
	private list: SelectList;
	private removeArmed = false;
	private readonly server: McpMenuServer;
	private readonly action: (action: McpServerAction) => void;
	private readonly cancel: () => void;

	constructor(server: McpMenuServer, onAction: (action: McpServerAction) => void, onCancel: () => void) {
		super();
		this.server = server;
		this.action = onAction;
		this.cancel = onCancel;

		this.addChild(new DynamicBorder());
		this.addChild(
			new Text(
				`${theme.bold(server.config.name)}  ${theme.fg("dim", `${server.config.source === "project" ? "project" : "global"} · ${transportLabel(server.config)}`)}`,
				1,
				0,
			),
		);
		const shortStatus = server.state?.error ? "error" : statusLabel(server);
		this.addChild(new Text(`  ${statusIcon(server)} ${shortStatus}`, 1, 0));
		if (server.state?.error) {
			this.addChild(new Text(`  ${theme.fg("error", truncate(server.state.error, 200))}`, 1, 0));
		}
		if (server.config.description) {
			this.addChild(new Text(theme.fg("dim", server.config.description), 1, 0));
		}
		this.addChild(new Spacer(1));

		this.list = new SelectList([], 12, getSelectListTheme(), LIST_LAYOUT);
		this.list.onSelect = (item) => this.handleAction(item.value as McpServerAction | `remove-confirm`);
		this.list.onCancel = () => this.cancel();
		this.addChild(this.list);
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("dim", "↑↓ move · enter select · esc back"), 1, 0));
		this.addChild(new DynamicBorder());
		this.rebuildItems();
	}

	private rebuildItems(): void {
		const server = this.server;
		const items: SelectItem[] = [];
		if (server.config.disabled) {
			items.push({
				value: "enable",
				label: "Enable server",
				description: "Write it to settings.json and connect on reload",
			});
		} else {
			items.push({
				value: "reconnect",
				label: "Reconnect",
				description: "Restart this server and rediscover its tools",
			});
			items.push({
				value: "disable",
				label: "Disable server",
				description: "Keep the configuration but do not start it",
			});
		}
		if (isHttp(server.config) && server.config.oauth) {
			items.push({
				value: "signin",
				label: server.credentialState === "signed-in" ? "Sign in again with OAuth…" : "Sign in with OAuth…",
				description: "Open the browser and wait for the callback",
			});
			if (server.credentialState !== "none") {
				items.push({
					value: "signout",
					label: "Forget OAuth sign-in",
					description: "Remove stored tokens and reconnect",
				});
			}
		}
		items.push({
			value: "tools",
			label: `View tools (${server.toolCount})…`,
			description:
				server.toolCount > 0 ? "Discovered tools and their descriptions" : "No tools discovered for this server",
		});
		items.push({ value: "edit", label: "Edit server…", description: "Name, transport, command or URL, description" });
		items.push({
			value: "remove",
			label: this.removeArmed ? "Confirm remove" : "Remove server…",
			description: this.removeArmed
				? "Press enter again to delete this server from its settings scope"
				: "Delete the configuration from its settings scope",
		});
		items.push({ value: "back", label: "Back", description: "Return to the server list" });
		this.list.setItems(items);
	}

	private handleAction(value: string): void {
		if (value === "remove") {
			if (!this.removeArmed) {
				this.removeArmed = true;
				this.rebuildItems();
				return;
			}
			this.action("remove");
			return;
		}
		if (value === "back") {
			this.cancel();
			return;
		}
		this.action(value as McpServerAction);
	}

	handleInput(keyData: string): void {
		this.list.handleInput(keyData);
	}
}

// ============================================================================
// Tools
// ============================================================================

export class McpToolsComponent extends Container {
	private readonly list: SelectList;

	constructor(server: McpMenuServer, tools: ToolInfo[], onBack: () => void) {
		super();
		const prefix = firstClassToolPrefix(server.config.name);
		// A gateway server registers one stub instead of first-class tools; show
		// whatever is registered under the server's prefix, including the stub.
		const matching = tools.filter(
			(tool) => tool.name.startsWith(prefix) || tool.name === `mcp__${server.config.name}`,
		);
		this.addChild(new DynamicBorder());
		this.addChild(
			new Text(
				`${theme.bold(`Tools · ${server.config.name}`)}  ${theme.fg("dim", `${matching.length} registered`)}`,
				1,
				0,
			),
		);
		this.addChild(new Spacer(1));
		const items: SelectItem[] = matching.map((tool) => ({
			value: tool.name,
			label: tool.name,
			description: truncate(tool.description ?? "", 140),
		}));
		if (matching.length === 0) {
			items.push({
				value: "none",
				label: "No tools discovered",
				description: server.config.disabled ? "The server is disabled" : "Connect or reconnect the server first",
			});
		}
		items.push({ value: "back", label: "Back", description: "Return to the server menu" });
		this.list = new SelectList(items, Math.min(items.length, 18), getSelectListTheme(), {
			minPrimaryColumnWidth: 22,
			maxPrimaryColumnWidth: 54,
		});
		this.list.onSelect = (item) => {
			if (item.value === "back" || item.value === "none") onBack();
		};
		this.list.onCancel = () => onBack();
		this.addChild(this.list);
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("dim", "esc back"), 1, 0));
		this.addChild(new DynamicBorder());
	}

	handleInput(keyData: string): void {
		this.list.handleInput(keyData);
	}
}

// ============================================================================
// Catalog
// ============================================================================

export class McpCatalogComponent extends Container {
	private readonly list: SelectList;

	constructor(installed: ReadonlySet<string>, onAdd: (entry: McpAppCatalogEntry) => void, onBack: () => void) {
		super();
		const entries = [...getMcpAppCatalog(), ...getBusinessMcpCatalog()];
		this.addChild(new DynamicBorder());
		this.addChild(
			new Text(
				`${theme.bold("App integrations")}  ${theme.fg("dim", `${entries.length} available · pick one to add it to settings.json`)}`,
				1,
				0,
			),
		);
		this.addChild(new Spacer(1));
		const items: SelectItem[] = entries.map((entry) => ({
			value: entry.id,
			label: `${installed.has(entry.name) ? "✓ " : ""}${entry.title}`,
			description: truncate(`${entry.description}${entry.requirements ? ` · ${entry.requirements}` : ""}`, 160),
		}));
		items.push({ value: "back", label: "Back", description: "Return to the server list" });
		this.list = new SelectList(items, Math.min(items.length, 18), getSelectListTheme(), {
			minPrimaryColumnWidth: 22,
			maxPrimaryColumnWidth: 44,
		});
		this.list.onSelect = (item) => {
			if (item.value === "back") {
				onBack();
				return;
			}
			const entry = entries.find((candidate) => candidate.id === item.value);
			if (entry) onAdd(entry);
		};
		this.list.onCancel = () => onBack();
		this.addChild(this.list);
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("dim", "↑↓ move · enter add · esc back"), 1, 0));
		this.addChild(new DynamicBorder());
	}

	handleInput(keyData: string): void {
		this.list.handleInput(keyData);
	}
}

// ============================================================================
// Add / edit form
// ============================================================================

export interface McpServerFormValues {
	name: string;
	transport: McpServerConfig["transport"];
	commandOrUrl: string;
	/** stdio only; parsed with shell-like quoting. */
	argsText: string;
	description: string;
	enabled: boolean;
	oauth: boolean;
	scope: McpServerScope;
}

/** Split a command's arguments, supporting single/double quotes and backslash escapes. */
export function splitArgs(text: string): string[] {
	const args: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;
	let escaped = false;
	for (const char of text) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = null;
			else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) {
				args.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}
	if (current) args.push(current);
	return args;
}

type FormField =
	| {
			kind: "text";
			key: "name" | "commandOrUrl" | "argsText" | "description";
			label: string;
			input: Input;
			hint?: string;
	  }
	| { kind: "toggle"; key: "transport" | "scope" | "enabled" | "oauth"; label: string; text: Text }
	| { kind: "action"; action: "save" | "cancel"; text: Text };

const TRANSPORTS: McpServerConfig["transport"][] = ["stdio", "http", "sse"];

export class McpServerFormComponent extends Container {
	private readonly fields: FormField[] = [];
	private readonly values: McpServerFormValues;
	private readonly mode: "add" | "edit";
	private readonly canUseProject: boolean;
	private readonly submit: (values: McpServerFormValues) => void;
	private readonly cancel: () => void;
	private focusIndex = 0;
	private readonly errorText: Text;
	private errorMessage: string | undefined;

	constructor(options: {
		mode: "add" | "edit";
		initial?: Partial<McpServerFormValues>;
		canUseProject: boolean;
		initialError?: string;
		onSubmit: (values: McpServerFormValues) => void;
		onCancel: () => void;
	}) {
		super();
		this.mode = options.mode;
		this.canUseProject = options.canUseProject;
		this.submit = options.onSubmit;
		this.cancel = options.onCancel;
		this.errorMessage = options.initialError;
		this.values = {
			name: options.initial?.name ?? "",
			transport: options.initial?.transport ?? "stdio",
			commandOrUrl: options.initial?.commandOrUrl ?? "",
			argsText: options.initial?.argsText ?? "",
			description: options.initial?.description ?? "",
			enabled: options.initial?.enabled ?? true,
			oauth: options.initial?.oauth ?? false,
			scope: options.initial?.scope ?? "global",
		};

		this.addChild(new DynamicBorder());
		this.addChild(
			new Text(
				`${theme.bold(options.mode === "add" ? "Add MCP server" : `Edit ${this.values.name}`)}  ${theme.fg("dim", "tab/↑↓ move · ←→/space toggle · enter next · esc cancel")}`,
				1,
				0,
			),
		);
		this.addChild(new Spacer(1));

		if (options.mode === "add") {
			this.addText("name", "Name", "Tool names become mcp__<name>__<tool>");
		}
		this.addToggle("Transport", "transport", "stdio runs a command; http and sse connect to a URL");
		this.addText(
			"commandOrUrl",
			"Command or URL",
			"stdio: the executable only (e.g. npx) · http/sse: https://example.com/mcp",
		);
		this.addText("argsText", "Arguments", "stdio only · space-separated; quotes are supported");
		this.addText("description", "Description", "Optional; used by MCP triage to decide when the server is relevant");
		if (options.mode === "add" && options.canUseProject) {
			this.addToggle("Scope", "scope", "Global settings, or this project's .a-coder-cli/settings.json");
		}
		this.addToggle("Enabled", "enabled", "Start the server when the session loads");
		this.addToggle("OAuth", "oauth", "HTTP/SSE servers only; ignored for stdio");
		this.addAction("save", "Save", "Write settings and reload MCP servers");
		this.addAction("cancel", "Cancel", "Discard the form");

		this.errorText = new Text("", 1, 0);
		this.addChild(new Spacer(1));
		this.addChild(this.errorText);
		this.renderError();
		this.refreshFocus();
	}

	private _focused = false;

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.refreshFocus();
	}

	private addText(key: "name" | "commandOrUrl" | "argsText" | "description", label: string, hint?: string): void {
		const input = new Input();
		input.setValue(this.values[key]);
		input.onSubmit = () => this.advance();
		input.onEscape = () => this.cancel();
		this.fields.push({ kind: "text", key, label, input, hint });
		this.addChild(new Text(`${label}`, 1, 0));
		if (hint) this.addChild(new Text(theme.fg("dim", `  ${hint}`), 0, 0));
		this.addChild(input);
		this.addChild(new Spacer(1));
	}

	private addToggle(label: string, key: "transport" | "scope" | "enabled" | "oauth", hint?: string): void {
		const text = new Text("", 1, 0);
		this.fields.push({ kind: "toggle", key, label, text });
		this.addChild(new Text(label, 1, 0));
		if (hint) this.addChild(new Text(theme.fg("dim", `  ${hint}`), 0, 0));
		this.addChild(text);
		this.addChild(new Spacer(1));
	}

	private addAction(action: "save" | "cancel", _label: string, hint: string): void {
		const text = new Text("", 1, 0);
		this.fields.push({ kind: "action", action, text });
		this.addChild(text);
		if (action === "save") this.addChild(new Text(theme.fg("dim", `  ${hint}`), 0, 0));
		this.addChild(new Spacer(1));
	}

	private toggleValue(field: Extract<FormField, { kind: "toggle" }>): string {
		switch (field.key) {
			case "transport":
				return this.values.transport;
			case "scope":
				return this.values.scope;
			case "enabled":
				return this.values.enabled ? "yes" : "no";
			case "oauth":
				return isHttpTransport(this.values.transport) && this.values.oauth ? "on" : "off";
		}
	}

	private isToggleActive(field: Extract<FormField, { kind: "toggle" }>): boolean {
		if (field.key === "oauth") return isHttpTransport(this.values.transport);
		if (field.key === "scope") return this.canUseProject && this.mode === "add";
		return true;
	}

	private cycle(field: Extract<FormField, { kind: "toggle" }>, direction: 1 | -1): void {
		if (!this.isToggleActive(field)) return;
		switch (field.key) {
			case "transport": {
				const index = TRANSPORTS.indexOf(this.values.transport);
				this.values.transport = TRANSPORTS[(index + direction + TRANSPORTS.length) % TRANSPORTS.length] ?? "stdio";
				if (!isHttpTransport(this.values.transport)) this.values.oauth = false;
				return;
			}
			case "scope":
				this.values.scope = this.values.scope === "global" ? "project" : "global";
				return;
			case "enabled":
				this.values.enabled = !this.values.enabled;
				return;
			case "oauth":
				this.values.oauth = !this.values.oauth;
				return;
		}
	}

	private refreshFocus(): void {
		this.fields.forEach((field, index) => {
			const active = index === this.focusIndex;
			if (field.kind === "text") {
				field.input.focused = active && this._focused;
			} else if (field.kind === "toggle") {
				const value = this.toggleValue(field);
				const marker = active && this._focused ? theme.fg("accent", "›") : " ";
				const fixed = this.isToggleActive(field);
				const suffix = fixed ? `  ${theme.fg("dim", "←→")}` : theme.fg("dim", " (fixed)");
				field.text.setText(`${marker} ${active ? theme.fg("accent", value) : value}${suffix}`);
			} else {
				const label = field.action === "save" ? (active ? "▸ Save" : "  Save") : active ? "▸ Cancel" : "  Cancel";
				field.text.setText(active ? theme.fg("accent", label) : label);
			}
		});
		// Labels for text fields are added at construction; the active marker is
		// the focused cursor, so nothing else changes here.
	}

	private renderError(): void {
		this.errorText.setText(this.errorMessage ? theme.fg("error", this.errorMessage) : "");
	}

	private advance(): void {
		this.focusIndex = (this.focusIndex + 1) % this.fields.length;
		this.refreshFocus();
	}

	private retreat(): void {
		this.focusIndex = (this.focusIndex - 1 + this.fields.length) % this.fields.length;
		this.refreshFocus();
	}

	private validate(): string | undefined {
		if (this.mode === "add" && !this.values.name.trim()) return "Name is required.";
		if (!this.values.commandOrUrl.trim()) {
			return this.values.transport === "stdio" ? "Command is required." : "URL is required.";
		}
		if (isHttpTransport(this.values.transport) && !/^https?:\/\//i.test(this.values.commandOrUrl.trim())) {
			return "HTTP and SSE servers need a full http(s):// URL.";
		}
		return undefined;
	}

	handleInput(keyData: string): void {
		if (keyData === "\t") {
			this.advance();
			return;
		}
		if (keyData === "\x1b[Z" || keyData === "\x1b[A") {
			this.retreat();
			return;
		}
		if (keyData === "\x1b[B") {
			this.advance();
			return;
		}
		if (keyData === "\x1b") {
			this.cancel();
			return;
		}
		const field = this.fields[this.focusIndex];
		if (!field) return;
		if (field.kind === "text") {
			field.input.handleInput(keyData);
			this.values[field.key] = field.input.getValue();
			return;
		}
		if (field.kind === "toggle") {
			if (keyData === " ") {
				this.cycle(field, 1);
				this.refreshFocus();
				return;
			}
			if (keyData === "\x1b[C") {
				this.cycle(field, 1);
				this.refreshFocus();
				return;
			}
			if (keyData === "\x1b[D") {
				this.cycle(field, -1);
				this.refreshFocus();
				return;
			}
			if (keyData === "\r" || keyData === "\n") {
				this.advance();
				return;
			}
			return;
		}
		if (field.action === "cancel") {
			if (keyData === "\r" || keyData === "\n" || keyData === " ") this.cancel();
		} else if (keyData === "\r" || keyData === "\n" || keyData === " ") {
			const error = this.validate();
			if (error) {
				this.errorMessage = error;
				this.renderError();
				return;
			}
			this.syncTextValues();
			this.submit({ ...this.values, name: this.values.name.trim(), commandOrUrl: this.values.commandOrUrl.trim() });
		}
	}

	private syncTextValues(): void {
		for (const field of this.fields) {
			if (field.kind === "text") this.values[field.key] = field.input.getValue();
		}
	}

	private get valuesSnapshot(): McpServerFormValues {
		return { ...this.values };
	}

	/** Values as typed so far, for reopening the form after a duplicate-name error. */
	getValues(): McpServerFormValues {
		this.syncTextValues();
		return this.valuesSnapshot;
	}
}

function isHttpTransport(transport: McpServerConfig["transport"]): boolean {
	return transport === "http" || transport === "sse";
}
