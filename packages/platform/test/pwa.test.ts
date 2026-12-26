import { afterEach, describe, expect, it } from "vitest";
import { type PlatformHarness, startPlatformHarness } from "./harness.ts";

const harnesses: PlatformHarness[] = [];
afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.close();
});

describe("PWA shell", () => {
	it("serves the shell, manifest and service worker publicly under /chord/pwa", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		const base = harness.platform.info.url;
		const shell = await fetch(new URL("/chord/pwa", base));
		expect(shell.status).toBe(200);
		const html = await shell.text();
		expect(html).toContain('rel="manifest" href="/chord/pwa/manifest.webmanifest"');
		expect(html).toContain("/api/signin/verify");
		expect(html).toContain("/transcript");
		expect(html).toContain("/turn");
		expect(html).toContain("sessionToken");
		expect(html).toContain('serviceWorker.register("/chord/pwa/sw.js")');

		const manifest = await fetch(new URL("/chord/pwa/manifest.webmanifest", base));
		expect(manifest.status).toBe(200);
		expect(await manifest.json()).toMatchObject({
			name: "A-Coder",
			start_url: "/chord/pwa",
			display: "standalone",
			icons: [expect.objectContaining({ src: "/chord/pwa/icon.svg", type: "image/svg+xml" })],
		});

		const icon = await fetch(new URL("/chord/pwa/icon.svg", base));
		expect(icon.status).toBe(200);
		expect(icon.headers.get("content-type")).toContain("image/svg+xml");
		expect(await icon.text()).toContain("<svg");

		const sw = await fetch(new URL("/chord/pwa/sw.js", base));
		expect(sw.status).toBe(200);
		const script = await sw.text();
		expect(script).toContain("caches.open(CACHE)");
		expect(script).toContain("/chord/pwa");
		expect(script).toContain("/chord/pwa/icon.svg");
	}, 120_000);
});
