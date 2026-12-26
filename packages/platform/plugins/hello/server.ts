// The hello plugin's server facet: a public health route (also used by tunnels) and the owner-authenticated
// routes that reach the session worker's Hello object. Every route except an explicit `public: true` one is
// admitted by the kit: no sign-in answers 401 before the plugin runs.

import { defineFacet, NavSections } from "@earendil-works/a-coder-platform/v1";
import { Http } from "@earendil-works/a-coder-platform/v1/server";
import { Hello } from "./contract.ts";

function nameOf(value: unknown): string {
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const name = (value as { readonly name?: unknown }).name;
		if (typeof name === "string" && name.length > 0) return name;
	}
	return "world";
}

export default defineFacet((host, self) => {
	// The app's navigation registry provider: other plugins may contribute sections after the hello plugin.
	host.serve(NavSections, { compose: (table) => table.map(({ value }) => value) });
	self.contribute(NavSections, { title: "Hello", path: "/hello" });
	self.contribute(Http, {
		routes: {
			"GET /health": {
				public: true,
				handler: async () => ({ kind: "json", value: { ok: true, service: "a-coder-platform" } }),
			},
			"GET /hello/:id": async (request, ctx) => {
				const hello = await ctx.get(Hello, { id: request.params.id ?? "" });
				return { kind: "json", value: { count: hello.count.value, last: hello.last.value } };
			},
			"POST /hello/:id": async (request, ctx) => {
				const body: unknown = await request.json();
				const hello = await ctx.get(Hello, { id: request.params.id ?? "" });
				const message = await hello.greet({ name: nameOf(body) }, ctx);
				return { kind: "json", value: { message, count: hello.count.value, last: hello.last.value } };
			},
		},
	});
});
