import { Check, Loader2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useConfirmStore } from "../../stores/confirm-store";

/**
 * Confirmation host — a docked action strip, not a modal. It slides in above
 * the status bar while a destructive action is waiting for a yes/no, with no
 * backdrop and no focus trap. Esc dismisses; the rest of the app stays usable.
 */
export function ConfirmHost() {
	const request = useConfirmStore((s) => s.request);
	const pending = useConfirmStore((s) => s.pending);
	const done = useConfirmStore((s) => s.done);
	const error = useConfirmStore((s) => s.error);
	const confirm = useConfirmStore((s) => s.confirm);
	const cancel = useConfirmStore((s) => s.cancel);
	const runSecondary = useConfirmStore((s) => s.runSecondary);
	const confirmRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (request) confirmRef.current?.focus();
	}, [request?.id]);

	useEffect(() => {
		if (!request) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				cancel();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [request, cancel]);

	if (!request) return null;

	return (
		<div className="pointer-events-none fixed inset-x-0 bottom-9 z-toast flex justify-center px-4">
			<div
				role="alert"
				aria-labelledby="confirm-title"
				aria-describedby={request.message ? "confirm-message" : undefined}
				className="pointer-events-auto flex w-full max-w-lg flex-col gap-2 rounded-pi-lg bg-pi-surface-overlay px-3.5 py-2.5 shadow-overlay"
			>
				<div className="flex items-start gap-2.5">
					<div className="min-w-0 flex-1">
						<h2 id="confirm-title" className="text-xs font-medium text-pi-text">
							{request.title}
						</h2>
						{request.message && (
							<p id="confirm-message" className="mt-0.5 text-2xs leading-relaxed text-pi-text-muted">
								{request.message}
							</p>
						)}
						{request.detail && (
							<p className="mt-1 truncate font-mono text-3xs text-pi-text-faint">{request.detail}</p>
						)}
						{error && (
							<p role="alert" className="mt-1.5 text-2xs text-pi-error">
								{error}
							</p>
						)}
					</div>
					<button
						type="button"
						onClick={cancel}
						disabled={pending || done}
						className="flex h-6 w-6 shrink-0 items-center justify-center rounded-pi-sm text-pi-text-faint hover-paint hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
						aria-label="Cancel"
					>
						<X className="h-3.5 w-3.5" />
					</button>
				</div>
				<div className="flex items-center justify-end gap-1.5">
					{request.secondaryAction && (
						<button
							type="button"
							data-confirm-role="secondary"
							onClick={runSecondary}
							disabled={pending || done}
							className="rounded-pi-sm px-2 py-1 text-2xs text-pi-text-muted hover-paint hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
						>
							{request.secondaryAction.label}
						</button>
					)}
					<button
						type="button"
						data-confirm-role="cancel"
						onClick={cancel}
						disabled={pending || done}
						className="rounded-pi-sm px-2 py-1 text-2xs text-pi-text-muted hover-paint hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
					>
						{request.cancelLabel ?? "Cancel"}
					</button>
					<button
						ref={confirmRef}
						type="button"
						onClick={() => void confirm()}
						disabled={pending || done}
						className={`flex min-w-[4.5rem] items-center justify-center gap-1.5 rounded-pi-sm px-2.5 py-1 text-2xs font-medium hover-paint focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-60 ${
							request.danger
								? "bg-pi-error text-white hover:bg-pi-error/90"
								: "bg-pi-accent text-pi-accent-foreground hover:bg-pi-accent-hover"
						}`}
					>
						{pending ? (
							<Loader2 className="h-3 w-3 animate-spin" aria-hidden />
						) : done ? (
							<Check className="h-3 w-3" aria-hidden />
						) : null}
						{done ? "Done" : (request.confirmLabel ?? "Confirm")}
					</button>
				</div>
			</div>
		</div>
	);
}
