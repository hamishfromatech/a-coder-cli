// Toast dispatch for browser store notifications: the page host renders the toast through the shared window event.

export function notifyError(title: string, message?: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("a-coder:toast", { detail: { kind: "error", title, message } }));
}

export function notifySuccess(title: string, message?: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("a-coder:toast", { detail: { kind: "success", title, message } }));
}
