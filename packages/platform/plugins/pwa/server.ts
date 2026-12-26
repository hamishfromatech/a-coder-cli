// Installable PWA shell served over /chord/pwa (public: the shell itself holds no data). The page stores a device
// token in memory, verifies it through /api/signin/verify and links to the owner/device flows; the service worker
// caches only the shell assets.

import { defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#111827">
<link rel="manifest" href="/chord/pwa/manifest.webmanifest">
<link rel="icon" href="/chord/pwa/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/chord/pwa/icon.svg">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="A-Coder">
<title>A-Coder</title>
<style>
body{font:14px system-ui;margin:0;background:#111827;color:#f3f4f6}
main{max-width:760px;margin:0 auto;padding:24px}
h1{font-size:20px}h2{font-size:14px;margin:18px 0 8px;color:#9ca3af;text-transform:uppercase;letter-spacing:.08em}
input,button,textarea{font:inherit;padding:8px;border-radius:8px;border:1px solid #374151;background:#1f2937;color:#f3f4f6}
button{cursor:pointer}button:disabled{opacity:.5;cursor:default}
section{display:grid;gap:10px;margin-top:16px}
.row{display:flex;gap:8px;align-items:center}.row>*{flex:1}.row button{flex:0 0 auto}
pre{background:#1f2937;padding:12px;border-radius:8px;overflow:auto;white-space:pre-wrap;max-height:320px}
.messages{display:grid;gap:8px;max-height:420px;overflow:auto;padding:10px;background:#0b1220;border:1px solid #374151;border-radius:10px}
.msg{padding:8px 10px;border-radius:8px;white-space:pre-wrap;line-height:1.45}
.msg.user{background:#1e3a5f;justify-self:end;max-width:85%}
.msg.assistant{background:#1f2937;justify-self:start;max-width:85%}
.msg.system{color:#9ca3af;font-size:12px}
.sessions{display:flex;flex-wrap:wrap;gap:6px}
.sessions button{font-size:12px;padding:5px 8px}
textarea{min-height:64px;resize:vertical}
.hint{color:#9ca3af;font-size:12px}
</style>
</head>
<body>
<main>
<h1>A-Coder</h1>
<p>Installable web client. Sign in with a device or invite token.</p>
<section>
<div class="row"><input id="token" type="password" placeholder="Device token" autocomplete="off"><button id="verify">Sign in</button></div>
<pre id="out">Not signed in.</pre>
</section>
<section id="app" hidden>
<div class="row"><input id="session" placeholder="Session id" value="desktop"><button id="load">Open session</button></div>
<div class="sessions" id="sessions"></div>
<h2>Transcript</h2>
<div class="messages" id="messages"></div>
<h2>Message</h2>
<textarea id="prompt" placeholder="Ask A-Coder anything"></textarea>
<div class="row"><span class="hint" id="status"></span><button id="send">Send</button></div>
</section>
</main>
<script>
var out = document.getElementById("out");
var app = document.getElementById("app");
var sessionInput = document.getElementById("session");
var messages = document.getElementById("messages");
var statusLine = document.getElementById("status");
var sendButton = document.getElementById("send");
var TOKEN_KEY = "a-coder-pwa-session-token";
function sessionToken() { return sessionStorage.getItem(TOKEN_KEY) || ""; }
function setStatus(text) { statusLine.textContent = text || ""; }
function addMessage(role, text) {
  var row = document.createElement("div");
  row.className = "msg " + (role === "assistant" ? "assistant" : role === "user" ? "user" : "system");
  row.textContent = text;
  messages.appendChild(row);
  messages.scrollTop = messages.scrollHeight;
}
async function api(path, options) {
  var headers = Object.assign({}, (options && options.headers) || {});
  var token = sessionToken();
  if (token) headers.Authorization = "Bearer " + token;
  if (options && options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  var response = await fetch(path, Object.assign({}, options || {}, { headers: headers }));
  var text = await response.text();
  var body = null;
  try { body = text ? JSON.parse(text) : null; } catch (error) { body = text; }
  if (!response.ok) {
    var reason = typeof body === "string" ? body : body && (body.message || body.error);
    throw new Error(reason || ("Request failed (" + response.status + ")"));
  }
  return body;
}
async function loadTranscript() {
  var id = sessionInput.value.trim() || "desktop";
  messages.textContent = "";
  setStatus("Loading transcript...");
  try {
    var rows = await api("/api/sessions/" + encodeURIComponent(id) + "/transcript");
    if (!Array.isArray(rows) || rows.length === 0) addMessage("system", "No messages in this session yet.");
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      addMessage(row.role, row.text || "");
    }
    localStorage.setItem("a-coder-pwa-session", id);
    setStatus("");
  } catch (error) { setStatus(error.message); }
}
async function loadSessions() {
  var list = document.getElementById("sessions");
  list.textContent = "";
  try {
    var rows = await api("/api/sessions");
    if (!Array.isArray(rows)) return;
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var button = document.createElement("button");
      button.type = "button";
      button.textContent = (row.name || row.id) + (row.messageCount ? " (" + row.messageCount + ")" : "");
      button.onclick = function (id) { return function () { sessionInput.value = id; void loadTranscript(); }; }(row.id);
      list.appendChild(button);
    }
  } catch (error) {
    if (String(error.message).indexOf("401") >= 0 || String(error.message).toLowerCase().indexOf("denied") >= 0) {
      sessionStorage.removeItem(TOKEN_KEY);
      out.textContent = "Session expired. Sign in again.";
      app.hidden = true;
    }
  }
}
async function openSession() {
  app.hidden = false;
  var saved = localStorage.getItem("a-coder-pwa-session");
  if (saved) sessionInput.value = saved;
  await loadSessions();
  await loadTranscript();
}
document.getElementById("verify").onclick = async function () {
  var token = document.getElementById("token").value.trim();
  if (!token) { out.textContent = "Enter a token first."; return; }
  try {
    var body = await api("/api/signin/verify", { method: "POST", body: JSON.stringify({ token: token }) });
    sessionStorage.setItem(TOKEN_KEY, body.sessionToken);
    out.textContent = "Signed in as " + (body.person ? body.person.name : body.token.name) + ".";
    await openSession();
  } catch (error) { out.textContent = error.message; }
};
document.getElementById("load").onclick = function () { void loadTranscript(); };
sendButton.onclick = async function () {
  var prompt = document.getElementById("prompt").value.trim();
  if (!prompt) return;
  var id = sessionInput.value.trim() || "desktop";
  document.getElementById("prompt").value = "";
  addMessage("user", prompt);
  sendButton.disabled = true;
  setStatus("Waiting for reply...");
  try {
    var result = await api("/api/sessions/" + encodeURIComponent(id) + "/turn", { method: "POST", body: JSON.stringify({ prompt: prompt }) });
    if (result && typeof result.reply === "string" && result.reply.length > 0) addMessage("assistant", result.reply);
    else await loadTranscript();
    setStatus("");
  } catch (error) { addMessage("system", error.message); setStatus(""); }
  finally { sendButton.disabled = false; }
};
if (sessionToken()) { out.textContent = "Signed in."; void openSession(); }
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/chord/pwa/sw.js").catch(function () {});
</script>
</body>
</html>`;

const MANIFEST = JSON.stringify(
	{
		name: "A-Coder",
		short_name: "A-Coder",
		start_url: "/chord/pwa",
		display: "standalone",
		background_color: "#111827",
		theme_color: "#111827",
		icons: [
			{
				src: "/chord/pwa/icon.svg",
				sizes: "any",
				type: "image/svg+xml",
				purpose: "any maskable",
			},
		],
	},
	null,
	2,
);

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="A-Coder">
<rect width="512" height="512" rx="112" fill="#111827"/>
<path d="M128 372 236 140h44l108 232h-58l-22-50h-104l-22 50zm94-98h74l-37-84z" fill="#f9fafb"/>
<circle cx="384" cy="128" r="32" fill="#f59e0b"/>
</svg>`;

const SERVICE_WORKER = `const CACHE = "a-coder-pwa-v1";
const ASSETS = ["/chord/pwa", "/chord/pwa/manifest.webmanifest", "/chord/pwa/icon.svg"];
self.addEventListener("install", (event) => { event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))); self.clients.claim(); });
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || !url.pathname.startsWith("/chord/pwa")) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});`;

function route(handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>): HttpRoute {
	return handler;
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /chord/pwa": {
				public: true,
				handler: route(async () => ({ kind: "html", body: SHELL, headers: { "Cache-Control": "no-store" } })),
			},
			"GET /chord/pwa/manifest.webmanifest": {
				public: true,
				handler: route(async () => ({
					kind: "json",
					value: JSON.parse(MANIFEST) as unknown as JsonValue,
					headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-store" },
				})),
			},
			"GET /chord/pwa/icon.svg": {
				public: true,
				handler: route(async () => ({
					kind: "html",
					body: ICON,
					headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
				})),
			},
			"GET /chord/pwa/sw.js": {
				public: true,
				handler: route(async () => ({
					kind: "html",
					body: SERVICE_WORKER,
					headers: { "Content-Type": "application/javascript", "Cache-Control": "no-store" },
				})),
			},
		},
	});
});
