import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { useDepsStore, type DependencyReport } from "../stores/deps-store";

/**
 * One "Setting up" step on first launch: verify each runtime requirement,
 * stage what is missing, and finish into the normal UI.
 *
 * This is deliberately not a wizard. It shows a single quiet line with the
 * app's hairline-progress idiom, and it does not appear at all when the check
 * finishes quickly (already staged, or nothing to stage). A source build
 * without a vendored bundle resolves instantly against the system PATH.
 */
export function DependencySetup({ onDone }: { onDone: () => void }) {
	const [message, setMessage] = useState("Checking what this app needs…");
	const [visible, setVisible] = useState(false);
	const doneRef = useRef(false);

	useEffect(() => {
		let unlisten: (() => void) | undefined;
		let cancelled = false;
		// Do not flash a screen for an instant check.
		const reveal = window.setTimeout(() => {
			if (!cancelled) setVisible(true);
		}, 220);

		void listen<{ message: string }>("deps://progress", (event) => {
			if (event.payload?.message) setMessage(event.payload.message);
		}).then((fn) => {
			if (cancelled) fn();
			else unlisten = fn;
		});

		void invoke<DependencyReport>("ensure_dependencies", { force: false })
			.then((report) => {
				useDepsStore.getState().setReport(report);
			})
			.catch((error) => {
				// Setup is best-effort: missing tools degrade features, they do not
				// block a chat. The boot card and Settings report what is missing.
				console.error("Dependency setup failed", error);
			})
			.finally(() => {
				if (cancelled || doneRef.current) return;
				doneRef.current = true;
				onDone();
			});

		return () => {
			cancelled = true;
			window.clearTimeout(reveal);
			unlisten?.();
		};
	}, [onDone]);

	if (!visible) return null;

	return (
		<div className="fixed inset-0 z-boot grid place-items-center bg-pi-bg">
			<div className="w-full max-w-sm px-8">
				<p className="text-[13px] text-pi-text-secondary">{message}</p>
				<div className="mt-3 h-px w-full overflow-hidden bg-pi-border">
					<div className="switch-progress h-px w-1/4 bg-pi-accent" />
				</div>
			</div>
		</div>
	);
}
