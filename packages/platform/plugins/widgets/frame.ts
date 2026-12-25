// The sandboxed frame a widget version runs in: strict CSP, an inline bridge script and the `pi` API (`pi.send`,
// `pi.state`, `pi.presence`). The frame is served with `sandbox="allow-scripts allow-modals"` on the iframe (no
// allow-same-origin), giving it an opaque origin; it reaches the host only through postMessage on WIDGET_BRIDGE_CHANNEL.

export const WIDGET_BRIDGE_CHANNEL = "acoder.widget";
export const WIDGET_SEND_MAX = 64 * 1024;
export const WIDGET_ERROR_MAX = 2_000;
export const WIDGET_PRESENCE_MAX = 4_096;
export const WIDGET_STATE_MAX = 1024 * 1024;
export const WIDGET_HTML_MAX = 2 * 1024 * 1024;
export const WIDGET_ERRORS_MAX = 20;
export const WIDGET_OPS_MAX = 512;

/** The widget frame's CSP: inline scripts/styles (one HTML file), https resources, no frames/forms/objects/plugins. */
export const WIDGET_FRAME_CSP = [
	"default-src 'none'",
	"script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https:",
	"style-src 'unsafe-inline' https:",
	"img-src data: blob: https:",
	"font-src data: https:",
	"media-src data: blob: https:",
	"connect-src https:",
	"worker-src blob:",
	"frame-src 'none'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"sandbox allow-scripts allow-modals",
].join("; ");

const BRIDGE_SCRIPT = `(() => {
	const channel = ${JSON.stringify(WIDGET_BRIDGE_CHANNEL)};
	const bridgeErrorMax = ${WIDGET_ERROR_MAX};
	const sendMax = ${WIDGET_SEND_MAX};
	const presenceMax = ${WIDGET_PRESENCE_MAX};
	const post = (message) => { try { parent.postMessage({ channel: channel, ...message }, "*"); } catch (_) {} };
	const clean = (text) => String(text).split(String(location.href)).join("widget").slice(0, bridgeErrorMax);
	const textOf = (values) => clean(values.map((value) => {
		try { return typeof value === "string" ? value : value instanceof Error ? String(value.stack || value) : JSON.stringify(value); }
		catch (_) { return String(value); }
	}).join(" "));
	const error = (source, values) => post({ kind: "error", source: source, text: textOf(values) });
	const originalError = console.error;
	console.error = (...values) => { error("console", values); originalError.apply(console, values); };
	addEventListener("error", (event) => error("uncaught", [event.error || event.message, event.filename ? event.filename + ":" + event.lineno + ":" + event.colno : ""].filter(Boolean)));
	addEventListener("unhandledrejection", (event) => error("uncaught", [event.reason || "Unhandled promise rejection"]));
	addEventListener("securitypolicyviolation", (event) => error("blocked", ["Blocked by the widget's security policy:", event.violatedDirective, event.blockedURI || ""]));
	const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
	let state = {};
	let revision = 0;
	let stateKnown = false;
	let pending = 0;
	let confirmed = {};
	const watchers = new Set();
	const stateWaiters = [];
	const changes = new Map();
	let changeSeq = 0;
	const notify = () => {
		for (const watcher of [...watchers]) {
			try { watcher(state, { pending: pending }); } catch (error) { console.error(error); }
		}
	};
	const receiveState = (message) => {
		state = message.state && typeof message.state === "object" ? message.state : {};
		confirmed = state;
		revision = typeof message.revision === "number" ? message.revision : revision;
		stateKnown = true;
		for (const resolve of stateWaiters.splice(0)) resolve(state);
		notify();
	};
	const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
	const same = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return a === b; } };
	const diff = (before, after, path, ops) => {
		if (same(before, after)) return;
		if (isObject(before) && isObject(after)) {
			for (const key of Object.keys(after)) diff(before[key], after[key], [...path, key], ops);
			for (const key of Object.keys(before)) if (!Object.prototype.hasOwnProperty.call(after, key)) ops.push(["d", [...path, key]]);
			return;
		}
		ops.push(["s", path, after]);
	};
	const clone = (value) => { try { return structuredClone(value); } catch (_) { return JSON.parse(JSON.stringify(value)); } };
	const stateApi = Object.freeze({
		get value() { return state; },
		get pending() { return pending; },
		get revision() { return revision; },
		get: () => stateKnown ? Promise.resolve(state) : new Promise((resolve) => stateWaiters.push(resolve)),
		watch: (watcher) => {
			watchers.add(watcher);
			try { watcher(state, { pending: pending }); } catch (error) { console.error(error); }
			return () => watchers.delete(watcher);
		},
		change: (mutator) => new Promise((resolve, reject) => {
			let draft;
			try { draft = clone(state); } catch (error) { reject(error); return; }
			try { mutator(draft); } catch (error) { reject(error); return; }
			const ops = [];
			diff(state, draft, [], ops);
			if (ops.length === 0) { resolve(state); return; }
			changeSeq += 1;
			const id = changeSeq + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
			pending += 1;
			state = draft;
			notify();
			changes.set(id, { resolve: resolve, reject: reject });
			post({ kind: "change", id: id, ops: ops });
		}),
	});
	let people = [];
	const presenceWatchers = new Set();
	const presenceApi = Object.freeze({
		get people() { return people; },
		get me() { return people.find((one) => one && one.me); },
		watch: (watcher) => {
			presenceWatchers.add(watcher);
			try { watcher(people); } catch (error) { console.error(error); }
			return () => presenceWatchers.delete(watcher);
		},
		set: (value) => {
			const json = JSON.stringify(value === undefined ? null : value);
			if (json.length > presenceMax) throw new Error("pi.presence.set: the value is " + json.length + " characters of JSON; at most " + presenceMax);
			post({ kind: "presence-set", json: json });
		},
	});
	const pendingSends = new Map();
	let sendSeq = 0;
	const send = (value) => new Promise((resolve, reject) => {
		let json;
		try { json = JSON.stringify(value); } catch (error) { reject(error); return; }
		if (json === undefined) { reject(new Error("pi.send: the value is not JSON")); return; }
		if (json.length > sendMax) { reject(new Error("pi.send: the value is " + json.length + " characters of JSON; at most " + sendMax)); return; }
		sendSeq += 1;
		const id = sendSeq + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
		pendingSends.set(id, { resolve: resolve, reject: reject });
		post({ kind: "send", id: id, json: json });
	});
	const run = async (id, code) => {
		try {
			const value = await new AsyncFunction(code)();
			let json;
			try { json = value === undefined ? undefined : JSON.stringify(value); } catch (error) { throw new Error("The value is not JSON: " + (error && error.message)); }
			post({ kind: "answer", id: id, ok: true, json: json });
		} catch (error) {
			post({ kind: "answer", id: id, ok: false, error: clean(String((error && error.stack) || error)) });
		}
	};
	addEventListener("message", (event) => {
		if (event.source !== parent) return;
		const message = event.data;
		if (!message || message.channel !== channel) return;
		if (message.kind === "state") receiveState(message);
		if (message.kind === "changed" && typeof message.id === "string") {
			const pendingChange = changes.get(message.id);
			changes.delete(message.id);
			if (pending !== 0) pending -= 1;
			if (message.ok) {
				if (typeof message.revision === "number") revision = message.revision;
				if (pendingChange) pendingChange.resolve(state);
			} else {
				state = confirmed;
				notify();
				if (pendingChange) pendingChange.reject(new Error(String(message.error || "The change was refused")));
			}
		}
		if (message.kind === "sent" && typeof message.id === "string") {
			const waiting = pendingSends.get(message.id);
			pendingSends.delete(message.id);
			if (waiting) {
				if (message.ok) waiting.resolve();
				else waiting.reject(new Error(String(message.error || "The send was refused")));
			}
		}
		if (message.kind === "presence" && Array.isArray(message.people)) {
			people = Object.freeze(message.people);
			for (const watcher of [...presenceWatchers]) {
				try { watcher(people); } catch (error) { console.error(error); }
			}
		}
		if (message.kind === "run" && typeof message.id === "string" && typeof message.code === "string") run(message.id, message.code);
	});
	Object.defineProperty(globalThis, "pi", { value: Object.freeze({ send: send, state: stateApi, presence: presenceApi }), enumerable: false });
	post({ kind: "ready" });
})();`;

function escapeAttribute(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

/**
 * A widget's HTML with the strict CSP meta tag and bridge script injected before its own scripts. A leading doctype
 * stays first so the document keeps standards mode.
 */
export function framedPage(html: string): string {
	const head = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(WIDGET_FRAME_CSP)}"><script>${BRIDGE_SCRIPT}</script>`;
	const doctype = /^(?:\s|<!--[\s\S]*?-->)*<!doctype\s+html\b[^>]*>/i.exec(html);
	if (doctype === null) return `${head}${html}`;
	const at = doctype[0].length;
	return `${html.slice(0, at)}${head}${html.slice(at)}`;
}
