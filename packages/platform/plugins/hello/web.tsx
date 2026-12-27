// The hello plugin's page facet: one app view and one Settings section so the desktop renderer shows the plugin's
// page as soon as the published web facet is applied.

import { appView, defineFacet, preferenceSection } from "@earendil-works/a-coder-platform/v1/web";
import { useState } from "react";

function HelloPage() {
	const [count, setCount] = useState(0);
	return (
		<div className="space-y-3">
			<div className="rounded-lg border border-pi-border bg-pi-surface-raised p-4 shadow-ring">
				<p className="text-xs font-semibold text-pi-text">Hello from the hello plugin</p>
				<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
					This settings page and its greeting counter are rendered from the plugin's web facet.
				</p>
				<button
					type="button"
					data-testid="hello-greet"
					onClick={() => setCount((value) => value + 1)}
					className="mt-3 inline-flex h-8 items-center rounded-md bg-pi-accent px-3 text-xs font-medium text-pi-accent-foreground transition-hover hover:bg-pi-accent-hover focus-visible:shadow-focus focus-visible:outline-none"
				>
					Greet ({count})
				</button>
			</div>
		</div>
	);
}

export default defineFacet((_host, self) => {
	appView(self, { id: "hello", title: "Hello", component: HelloPage });
	preferenceSection(self, { name: "hello", title: "Hello", order: 5, component: HelloPage });
});
