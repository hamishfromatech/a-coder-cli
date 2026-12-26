// Re-export the shared toast store (global singleton so plugin web facets and the desktop shell share one queue).
import { toast } from "../../../packages/platform/plugins-shared/toast.ts";

export * from "../../../packages/platform/plugins-shared/toast.ts";

// Plugin web facets dispatch toasts through the shared window event.
if (typeof window !== "undefined") {
	window.addEventListener("a-coder:toast", (event) => {
		const detail = (
			event as CustomEvent<{ readonly kind?: unknown; readonly title?: unknown; readonly message?: unknown }>
		).detail;
		if (detail === null || typeof detail !== "object" || typeof detail.title !== "string") return;
		const kind =
			detail.kind === "success" || detail.kind === "warning" || detail.kind === "error" ? detail.kind : "info";
		const message = typeof detail.message === "string" ? detail.message : undefined;
		toast[kind](detail.title, message);
	});
}
