/**
 * Portable browser and desktop automation helpers exposed to codemode/recipe scripts.
 *
 * The helpers normalize the two browser transports A-Coder supports today — the
 * Chrome DevTools MCP server (`chrome-devtools`, driving Chrome over CDP) and the
 * embedded desktop browser MCP server (`desktop-browser`) — plus cua-driver's
 * `computer` tool. Every call still goes through the normal nested tool pipeline,
 * so validation, permission checks and the session's tool record apply.
 */

import type { ImageContent } from "@earendil-works/pi-ai";
import type { CodemodeTool } from "@earendil-works/pi-codemode";

export interface AutomationToolResult {
	isError: boolean;
	text: string;
	images: ImageContent[];
	structured?: unknown;
	details?: unknown;
}

export interface AutomationCaller {
	/** Registered tool names callable from the session. */
	names(): readonly string[];
	/** Invoke one registered tool through the session's nested call pipeline. */
	call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<AutomationToolResult>;
}

export interface AutomationElement {
	ref: string;
	role: string;
	name: string;
	state: string;
	disabled?: boolean;
}

export interface AutomationObservation {
	backend: string;
	ok: boolean;
	text: string;
	images: ImageContent[];
	image: ImageContent | null;
	elements: AutomationElement[];
	details?: unknown;
	payload?: unknown;
}

export interface AutomationGlobalsOptions {
	/** Recipe/script arguments exposed by the host; currently only used for documentation. */
	signal?: AbortSignal;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(name: string, problem: string): never {
	throw new Error(`${name}() ${problem}`);
}

function optionRecord(name: string, value: unknown): JsonRecord {
	if (value === undefined || value === null) return {};
	if (!isRecord(value)) fail(name, `expects an options object, got ${describeValue(value)}`);
	return value;
}

function describeValue(value: unknown): string {
	if (value === undefined || value === null) return String(value);
	if (Array.isArray(value)) return value.length === 0 ? "an empty array" : "an array";
	if (typeof value === "object") {
		const keys = Object.keys(value);
		return keys.length === 0 ? "{}" : `{ ${keys.slice(0, 6).join(", ")}${keys.length > 6 ? ", ..." : ""} }`;
	}
	return typeof value === "string" ? "a string" : `a ${typeof value}`;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Automation call aborted"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new Error("Automation call aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function imageOf(result: AutomationToolResult): ImageContent | null {
	return result.images[0] ?? null;
}

function parseJsonObject(text: string): JsonRecord | undefined {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{")) return undefined;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function parseBrowserElements(text: string): AutomationElement[] {
	const elements: AutomationElement[] = [];
	for (const line of text.split("\n")) {
		const desktop = /\[(r\d+)\]\s+(\S+)(?:\s+("(?:\\.|[^"\\])*"))?(.*)$/.exec(line);
		if (desktop) {
			let name = "";
			if (desktop[3]) {
				try {
					const parsed: unknown = JSON.parse(desktop[3]);
					if (typeof parsed === "string") name = parsed;
				} catch {
					// Keep the raw token when the page emitted an unparseable label.
				}
			}
			const state = (desktop[4] ?? "").trim();
			elements.push({
				ref: desktop[1],
				role: desktop[2],
				name,
				state,
				...(/\bdisabled\b/.test(state) ? { disabled: true } : {}),
			});
			continue;
		}
		const chrome = /^\s*uid=(\S+)\s+(\S+)(?:\s+("(?:\\.|[^"\\])*"))?(.*)$/.exec(line);
		if (chrome) {
			let name = "";
			if (chrome[3]) {
				try {
					const parsed: unknown = JSON.parse(chrome[3]);
					if (typeof parsed === "string") name = parsed;
				} catch {
					// As above: preserve the rest of the snapshot line.
				}
			}
			const state = (chrome[4] ?? "").trim();
			elements.push({
				ref: chrome[1],
				role: chrome[2],
				name,
				state,
				...(/\bdisabled\b/.test(state) ? { disabled: true } : {}),
			});
		}
	}
	return elements;
}

function parseComputerElements(text: string): AutomationElement[] {
	const elements: AutomationElement[] = [];
	for (const line of text.split("\n")) {
		const match = /^\s*#(\d+)\s+(\S+)\s+("(?:\\.|[^"\\])*")(?:\s+@.*)?$/.exec(line);
		if (!match) continue;
		let name = "";
		try {
			const parsed: unknown = JSON.parse(match[3]);
			if (typeof parsed === "string") name = parsed;
		} catch {
			// Keep the empty label; the driver's line is still visible in text.
		}
		elements.push({ ref: match[1], role: match[2], name, state: "" });
	}
	return elements;
}

function normalizeBrowserObservation(backend: string, result: AutomationToolResult): AutomationObservation {
	let text = result.text;
	let payload: JsonRecord | undefined;
	let ok = !result.isError;
	// The desktop-browser MCP server wraps page results in JSON, sometimes
	// followed by a quietMs note. Unwrap its result so scripts see clean page
	// text and can inspect the structured payload.
	const withoutNote = text.replace(/\n\n\(quietMs = [\s\S]*\)\s*$/, "");
	const parsed = parseJsonObject(withoutNote);
	if (parsed) {
		payload = parsed;
		const inner = isRecord(parsed.result) ? parsed.result : undefined;
		if (inner) {
			if (inner.ok === false) ok = false;
			if (typeof inner.text === "string") text = inner.text;
			payload = inner;
		} else if (parsed.ok === false) {
			ok = false;
		}
	}
	const elements = parseBrowserElements(text);
	const observation: AutomationObservation = {
		backend,
		ok,
		text,
		images: result.images,
		image: imageOf(result),
		elements,
		...(result.details !== undefined ? { details: result.details } : {}),
		...(payload ? { payload } : {}),
	};
	return observation;
}

function normalizeComputerObservation(result: AutomationToolResult): AutomationObservation {
	const details = isRecord(result.details) ? result.details : undefined;
	const payload = details ?? parseJsonObject(result.text);
	const ok = !result.isError && payload?.ok !== false;
	return {
		backend: "cua",
		ok,
		text: result.text,
		images: result.images,
		image: imageOf(result),
		elements: parseComputerElements(result.text),
		...(result.details !== undefined ? { details: result.details } : {}),
		...(payload ? { payload } : {}),
	};
}

interface BrowserBackend {
	id: "chrome-devtools" | "desktop-browser";
	/** First-class MCP tool prefix, when the server's tools were registered individually. */
	prefix?: string;
	/** Gateway stub (`mcp_<server>`) used when an MCP server exceeds the first-class tool budget. */
	gatewayTool?: string;
}

function findPrefix(names: readonly string[], toolName: string): string | undefined {
	const suffix = `__${toolName}`;
	const name = names.find((candidate) => candidate.startsWith("mcp__") && candidate.endsWith(suffix));
	return name ? name.slice(0, -toolName.length) : undefined;
}

function findGateway(names: readonly string[], normalizedServer: string): string | undefined {
	return names.find((name) => {
		if (!name.startsWith("mcp_") || name.startsWith("mcp__")) return false;
		const tail = name
			.slice(4)
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "");
		return tail === normalizedServer;
	});
}

export function detectBrowserBackends(names: readonly string[]): BrowserBackend[] {
	const backends: BrowserBackend[] = [];
	const chrome = findPrefix(names, "navigate_page");
	if (chrome && names.includes(`${chrome}take_snapshot`)) {
		backends.push({ id: "chrome-devtools", prefix: chrome });
	} else {
		const chromeGateway = findGateway(names, "chromedevtools");
		if (chromeGateway) backends.push({ id: "chrome-devtools", gatewayTool: chromeGateway });
	}
	const desktop = findPrefix(names, "browser_navigate");
	if (desktop && names.includes(`${desktop}browser_snapshot`)) {
		backends.push({ id: "desktop-browser", prefix: desktop });
	} else {
		const desktopGateway = findGateway(names, "desktopbrowser");
		if (desktopGateway) backends.push({ id: "desktop-browser", gatewayTool: desktopGateway });
	}
	return backends;
}

function backendSupports(names: readonly string[], backend: BrowserBackend, method: string): boolean {
	if (backend.gatewayTool) return true;
	return backend.prefix !== undefined && names.includes(`${backend.prefix}${method}`);
}

function requireString(name: string, value: unknown, label: string): string {
	if (typeof value !== "string" || value.length === 0) {
		fail(name, `${label} must be a non-empty string, got ${describeValue(value)}`);
	}
	return value;
}

function targetRef(name: string, target: unknown): string {
	if (typeof target === "string" && target.length > 0) return target;
	if (isRecord(target) && typeof target.ref === "string" && target.ref.length > 0) return target.ref;
	return fail(name, `requires an element ref or { ref }, got ${describeValue(target)}`);
}

/**
 * Build the `browser.*` and `desktop.*` globals. They are frozen namespace
 * objects inside the QuickJS sandbox (codemode groups dotted names).
 */
export function createAutomationGlobals(caller: AutomationCaller): CodemodeTool[] {
	let selected: BrowserBackend | undefined;

	const sameBackend = (a: BrowserBackend | undefined, b: BrowserBackend | undefined) =>
		a !== undefined && b !== undefined && a.id === b.id && a.prefix === b.prefix && a.gatewayTool === b.gatewayTool;

	const currentBackend = (name: string): BrowserBackend => {
		const backends = detectBrowserBackends(caller.names());
		if (backends.length === 0) {
			fail(
				name,
				"found no browser backend. Connect the chrome-devtools MCP server or enable the desktop-browser MCP server.",
			);
		}
		if (selected) {
			const stillThere = backends.find((backend) => sameBackend(backend, selected));
			if (stillThere) return stillThere;
			selected = undefined;
		}
		return backends[0];
	};

	const call = async (
		name: string,
		toolName: string,
		args: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<AutomationToolResult> => {
		if (!caller.names().includes(toolName)) {
			fail(name, `needs the ${toolName} tool, which is not available in this session`);
		}
		const result = await caller.call(toolName, args, signal);
		if (result.isError) {
			throw new Error(`${name}() failed: ${result.text || `${toolName} returned an error`}`);
		}
		return result;
	};

	const callBrowserMethod = async (
		globalName: string,
		backend: BrowserBackend,
		method: string,
		args: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<AutomationToolResult> => {
		if (backend.gatewayTool) {
			return call(globalName, backend.gatewayTool, { tool: method, arguments: args }, signal);
		}
		if (!backend.prefix) fail(globalName, `has no transport for ${backend.id}`);
		return call(globalName, `${backend.prefix}${method}`, args, signal);
	};

	const browserCall = async (
		globalName: string,
		method: string,
		args: Record<string, unknown>,
		signal: AbortSignal,
	): Promise<AutomationObservation> => {
		const backend = currentBackend(globalName);
		const result = await callBrowserMethod(globalName, backend, method, args, signal);
		return normalizeBrowserObservation(backend.id, result);
	};

	const desktopCall = async (
		globalName: string,
		action: string,
		options: JsonRecord,
		signal: AbortSignal,
	): Promise<AutomationObservation> => {
		const result = await call(globalName, "computer", { ...options, action }, signal);
		return normalizeComputerObservation(result);
	};

	const browserAvailable = (): JsonRecord => {
		const names = caller.names();
		const backends = detectBrowserBackends(names);
		return {
			browsers: backends.map((backend) => backend.id),
			default: backends[0]?.id ?? null,
			selected: selected?.id ?? null,
			desktop: names.includes("computer"),
		};
	};

	const globals: CodemodeTool[] = [
		{
			name: "browser.available",
			signature: "(): { browsers: string[], default: string | null, selected: string | null, desktop: boolean }",
			execute: () => browserAvailable(),
		},
		{
			name: "browser.use",
			spread: true,
			signature: '(backend?: "auto" | "chrome" | "desktop" | "chrome-devtools" | "desktop-browser"): object',
			execute: (args) => {
				const [value] = args as unknown[];
				if (value === undefined || value === null || value === "auto") {
					selected = undefined;
					return browserAvailable();
				}
				if (typeof value !== "string") fail("browser.use", `expects a backend name, got ${describeValue(value)}`);
				const alias = value === "chrome" ? "chrome-devtools" : value === "desktop" ? "desktop-browser" : value;
				const backends = detectBrowserBackends(caller.names());
				const found = backends.find((backend) => backend.id === alias);
				if (!found) {
					fail(
						"browser.use",
						`unknown or unavailable backend ${JSON.stringify(value)}. Available: ${backends.map((b) => b.id).join(", ") || "none"}.`,
					);
				}
				selected = found;
				return browserAvailable();
			},
		},
		{
			name: "browser.open",
			spread: true,
			signature: "(url: string, options?: { newTab?: boolean }): Promise<object>",
			execute: async (args, { signal }) => {
				const [url, rawOptions] = args as unknown[];
				const target = requireString("browser.open", url, "url");
				const options = optionRecord("browser.open", rawOptions);
				const backend = currentBackend("browser.open");
				if (backend.id === "chrome-devtools") {
					if (options.newTab === true && backendSupports(caller.names(), backend, "new_page")) {
						const result = await callBrowserMethod("browser.open", backend, "new_page", { url: target }, signal);
						return normalizeBrowserObservation(backend.id, result);
					}
					return browserCall("browser.open", "navigate_page", { type: "url", url: target }, signal);
				}
				const result = await browserCall("browser.open", "browser_navigate", { url: target }, signal);
				if (result.text.startsWith("Opening ")) await delay(1000, signal);
				return result;
			},
		},
		{
			name: "browser.snapshot",
			spread: true,
			signature: "(options?: { fullPage?: boolean, verbose?: boolean, ref?: string }): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawOptions] = args as unknown[];
				const options = optionRecord("browser.snapshot", rawOptions);
				const backend = currentBackend("browser.snapshot");
				if (backend.id === "chrome-devtools") {
					return browserCall(
						"browser.snapshot",
						"take_snapshot",
						options.verbose === true ? { verbose: true } : {},
						signal,
					);
				}
				return browserCall(
					"browser.snapshot",
					"browser_snapshot",
					{
						...(options.fullPage === true ? { fullPage: true } : {}),
						...(typeof options.ref === "string" ? { ref: options.ref } : {}),
					},
					signal,
				);
			},
		},
		{
			name: "browser.find",
			spread: true,
			signature: "(query: string, options?: { role?: string, limit?: number, fullPage?: boolean }): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawQuery, rawOptions] = args as unknown[];
				const query = requireString("browser.find", rawQuery, "query");
				const options = optionRecord("browser.find", rawOptions);
				const snapshot = await (async () => {
					const backend = currentBackend("browser.find");
					const result =
						backend.id === "chrome-devtools"
							? await browserCall("browser.find", "take_snapshot", {}, signal)
							: await browserCall(
									"browser.find",
									"browser_snapshot",
									options.fullPage === true ? { fullPage: true } : {},
									signal,
								);
					return result;
				})();
				const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
				const roleFilter = typeof options.role === "string" ? options.role.toLowerCase() : undefined;
				const limit =
					typeof options.limit === "number" && Number.isFinite(options.limit)
						? Math.max(1, Math.min(100, Math.trunc(options.limit)))
						: 20;
				const matches = snapshot.elements
					.filter((element) => {
						if (roleFilter && element.role.toLowerCase() !== roleFilter) return false;
						const haystack = `${element.role} ${element.name} ${element.state}`.toLowerCase();
						return terms.every((term) => haystack.includes(term));
					})
					.slice(0, limit);
				return { ...snapshot, matches };
			},
		},
		{
			name: "browser.click",
			spread: true,
			signature: "(target: string | { ref: string }): Promise<object>",
			execute: async (args, { signal }) => {
				const [target] = args as unknown[];
				const ref = targetRef("browser.click", target);
				const backend = currentBackend("browser.click");
				return backend.id === "chrome-devtools"
					? browserCall("browser.click", "click", { uid: ref }, signal)
					: browserCall("browser.click", "browser_click", { ref }, signal);
			},
		},
		{
			name: "browser.clickAt",
			spread: true,
			signature: "(x: number, y: number): Promise<object>",
			execute: async (args, { signal }) => {
				const [x, y] = args as unknown[];
				if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
					fail("browser.clickAt", `requires finite x and y, got ${describeValue(x)}, ${describeValue(y)}`);
				}
				const backend = currentBackend("browser.clickAt");
				if (backend.id === "chrome-devtools") {
					if (!backendSupports(caller.names(), backend, "click_at")) {
						fail("browser.clickAt", "the chrome-devtools server does not expose click_at");
					}
					return browserCall("browser.clickAt", "click_at", { x, y }, signal);
				}
				return browserCall("browser.clickAt", "browser_click_at", { x, y }, signal);
			},
		},
		{
			name: "browser.fill",
			spread: true,
			signature: "(target: string | { ref: string }, text: string, options?: { submit?: boolean }): Promise<object>",
			execute: async (args, { signal }) => {
				const [target, text, rawOptions] = args as unknown[];
				const ref = targetRef("browser.fill", target);
				const value =
					typeof text === "string"
						? text
						: fail("browser.fill", `text must be a string, got ${describeValue(text)}`);
				const options = optionRecord("browser.fill", rawOptions);
				const backend = currentBackend("browser.fill");
				if (backend.id === "desktop-browser") {
					return browserCall(
						"browser.fill",
						"browser_type",
						{ ref, text: value, submit: options.submit === true },
						signal,
					);
				}
				const filled = await browserCall("browser.fill", "fill", { uid: ref, value }, signal);
				if (options.submit !== true) return filled;
				const pressed = await browserCall("browser.press", "press_key", { key: "Enter" }, signal);
				return { ...pressed, text: `${filled.text}\n${pressed.text}`.trim() };
			},
		},
		{
			name: "browser.type",
			spread: true,
			signature: "(target: string | { ref: string }, text: string, options?: { submit?: boolean }): Promise<object>",
			execute: async (args, context) => {
				// Alias of browser.fill; dispatch through the same validation path.
				const fill = globals.find((global) => global.name === "browser.fill");
				if (!fill) fail("browser.type", "internal error: browser.fill is missing");
				return fill.execute(args, context);
			},
		},
		{
			name: "browser.select",
			spread: true,
			signature: "(target: string | { ref: string }, value: string): Promise<object>",
			execute: async (args, { signal }) => {
				const [target, value] = args as unknown[];
				const ref = targetRef("browser.select", target);
				const selectedValue = requireString("browser.select", value, "value");
				const backend = currentBackend("browser.select");
				return backend.id === "chrome-devtools"
					? browserCall("browser.select", "fill", { uid: ref, value: selectedValue }, signal)
					: browserCall("browser.select", "browser_select", { ref, value: selectedValue }, signal);
			},
		},
		{
			name: "browser.press",
			spread: true,
			signature: "(key: string): Promise<object>",
			execute: async (args, { signal }) => {
				const [key] = args as unknown[];
				const pressed = requireString("browser.press", key, "key");
				const backend = currentBackend("browser.press");
				return backend.id === "chrome-devtools"
					? browserCall("browser.press", "press_key", { key: pressed }, signal)
					: browserCall("browser.press", "browser_press", { key: pressed }, signal);
			},
		},
		{
			name: "browser.scroll",
			spread: true,
			signature: '(direction?: "down" | "up" | "top", amount?: number): Promise<object>',
			execute: async (args, { signal }) => {
				const [rawDirection] = args as unknown[];
				const direction = rawDirection === "up" || rawDirection === "top" ? rawDirection : "down";
				const backend = currentBackend("browser.scroll");
				if (backend.id === "desktop-browser") {
					return browserCall("browser.scroll", "browser_scroll", { direction }, signal);
				}
				const expression =
					direction === "top"
						? "window.scrollTo(0, 0)"
						: direction === "up"
							? "window.scrollBy(0, -window.innerHeight * 0.85)"
							: "window.scrollBy(0, window.innerHeight * 0.85)";
				return browserCall(
					"browser.scroll",
					"evaluate_script",
					{ function: `() => (${expression})`, waitForStableDom: false },
					signal,
				);
			},
		},
		{
			name: "browser.screenshot",
			spread: true,
			signature: "(options?: { fullPage?: boolean }): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawOptions] = args as unknown[];
				const options = optionRecord("browser.screenshot", rawOptions);
				const backend = currentBackend("browser.screenshot");
				return backend.id === "chrome-devtools"
					? browserCall(
							"browser.screenshot",
							"take_screenshot",
							{ format: "png", ...(options.fullPage === true ? { fullPage: true } : {}) },
							signal,
						)
					: browserCall("browser.screenshot", "browser_screenshot", {}, signal);
			},
		},
		{
			name: "browser.evaluate",
			spread: true,
			signature: "(expression: string): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawExpression] = args as unknown[];
				const expression = requireString("browser.evaluate", rawExpression, "expression");
				const backend = currentBackend("browser.evaluate");
				return backend.id === "chrome-devtools"
					? browserCall(
							"browser.evaluate",
							"evaluate_script",
							{ function: `() => (${expression})`, waitForStableDom: false },
							signal,
						)
					: browserCall("browser.evaluate", "browser_run_script", { script: `return (${expression});` }, signal);
			},
		},
		{
			name: "browser.tabs",
			spread: true,
			signature: "(): Promise<object>",
			execute: async (_args, { signal }) => {
				const backend = currentBackend("browser.tabs");
				return backend.id === "chrome-devtools"
					? browserCall("browser.tabs", "list_pages", {}, signal)
					: browserCall("browser.tabs", "browser_tabs", {}, signal);
			},
		},
		{
			name: "browser.waitFor",
			spread: true,
			signature: "(text: string, options?: { timeoutMs?: number, visible?: boolean }): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawText, rawOptions] = args as unknown[];
				const text = requireString("browser.waitFor", rawText, "text");
				const options = optionRecord("browser.waitFor", rawOptions);
				const timeoutMs =
					typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
						? Math.max(100, Math.min(60_000, Math.trunc(options.timeoutMs)))
						: 10_000;
				const backend = currentBackend("browser.waitFor");
				if (backend.id === "chrome-devtools" && backendSupports(caller.names(), backend, "wait_for")) {
					await callBrowserMethod(
						"browser.waitFor",
						backend,
						"wait_for",
						{
							text: [text],
							timeout: timeoutMs,
							...(options.visible === true ? { visible: true } : {}),
						},
						signal,
					);
					return browserCall("browser.waitFor", "take_snapshot", {}, signal);
				}
				const deadline = Date.now() + timeoutMs;
				while (true) {
					const snapshot = await (async () => {
						const current = currentBackend("browser.waitFor");
						return current.id === "chrome-devtools"
							? browserCall("browser.waitFor", "take_snapshot", {}, signal)
							: browserCall("browser.waitFor", "browser_snapshot", {}, signal);
					})();
					if (snapshot.text.includes(text)) return snapshot;
					if (Date.now() >= deadline) {
						fail("browser.waitFor", `timed out after ${timeoutMs}ms waiting for ${JSON.stringify(text)}`);
					}
					await delay(250, signal);
				}
			},
		},
		{
			name: "desktop.available",
			spread: true,
			signature: "(): boolean",
			execute: () => caller.names().includes("computer"),
		},
		{
			name: "desktop.capture",
			spread: true,
			signature:
				"(options?: { app?: string, mode?: 'som' | 'vision' | 'ax', pid?: number, window_id?: number }): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawOptions] = args as unknown[];
				return desktopCall("desktop.capture", "capture", optionRecord("desktop.capture", rawOptions), signal);
			},
		},
		{
			name: "desktop.act",
			spread: true,
			signature: "(action: string, options?: object): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawAction, rawOptions] = args as unknown[];
				const action = requireString("desktop.act", rawAction, "action");
				return desktopCall("desktop.act", action, optionRecord("desktop.act", rawOptions), signal);
			},
		},
		{
			name: "desktop.batch",
			spread: true,
			signature: "(steps: object[], options?: object): Promise<object>",
			execute: async (args, { signal }) => {
				const [rawSteps, rawOptions] = args as unknown[];
				if (!Array.isArray(rawSteps)) {
					fail("desktop.batch", `steps must be an array, got ${describeValue(rawSteps)}`);
				}
				return desktopCall(
					"desktop.batch",
					"run_steps",
					{ ...optionRecord("desktop.batch", rawOptions), steps: rawSteps },
					signal,
				);
			},
		},
	];
	return globals;
}
