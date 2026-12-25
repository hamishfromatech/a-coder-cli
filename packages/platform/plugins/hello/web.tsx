// The hello plugin's page facet: one app view and one Settings section so the desktop renderer shows the plugin's
// page as soon as the published web facet is applied.

import { appView, defineFacet, preferenceSection } from "@earendil-works/a-coder-platform/v1/web";
import { useState } from "react";

function HelloPage() {
	const [count, setCount] = useState(0);
	return (
		<div className="space-y-3 p-4">
			<h2 className="text-sm font-semibold text-pi-text">Hello from the hello plugin</h2>
			<p className="text-2xs text-pi-text-muted">This page is rendered from the plugin's web facet.</p>
			<button
				type="button"
				data-testid="hello-greet"
				onClick={() => setCount((value) => value + 1)}
				className="rounded border border-pi-border px-2 py-1 text-xs text-pi-text"
			>
				Greet ({count})
			</button>
		</div>
	);
}

export default defineFacet((_host, self) => {
	appView(self, { id: "hello", title: "Hello", component: HelloPage });
	preferenceSection(self, { name: "hello", title: "Hello", order: 5, component: HelloPage });
});
