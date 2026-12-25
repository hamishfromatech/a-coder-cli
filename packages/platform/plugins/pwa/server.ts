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
<style>body{font:14px system-ui;margin:0;background:#111827;color:#f3f4f6}main{max-width:560px;margin:0 auto;padding:24px}h1{font-size:20px}input,button{font:inherit;padding:8px;border-radius:8px;border:1px solid #374151;background:#1f2937;color:#f3f4f6}button{cursor:pointer}section{display:grid;gap:10px;margin-top:16px}pre{background:#1f2937;padding:12px;border-radius:8px;overflow:auto}</style>
</head>
<body>
<main>
<h1>A-Coder</h1>
<p>Installable web client shell. Sign in with a device or invite token.</p>
<section>
<input id="token" type="password" placeholder="Device token" autocomplete="off">
<button id="verify">Verify token</button>
<pre id="out">Not signed in.</pre>
<button id="health">Check server health</button>
</section>
</main>
<script>
const out = document.getElementById("out");
document.getElementById("verify").onclick = async () => {
  const token = document.getElementById("token").value.trim();
  if (!token) { out.textContent = "Enter a token first."; return; }
  const response = await fetch("/api/signin/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  const body = await response.json().catch(() => ({}));
  out.textContent = response.ok ? "Signed in as " + (body.person ? body.person.name : body.token.name) : "Sign-in refused (" + response.status + ")";
};
document.getElementById("health").onclick = async () => {
  const response = await fetch("/health");
  out.textContent = response.ok ? "Server healthy" : "Server answered " + response.status;
};
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/chord/pwa/sw.js").catch(() => {});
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
