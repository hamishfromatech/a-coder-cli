// Shell integration for the Office panel: ask the desktop shell to open a coworker session file through the shared
// window event (the shell owns tabs/session switching).

export function openOfficeSessionFile(path: string): Promise<boolean> {
	window.dispatchEvent(new CustomEvent("a-coder:open-session", { detail: { path } }));
	return Promise.resolve(true);
}

function stopVoiceCall(): Promise<void> {
	return new Promise((resolve) => {
		let settled = false;
		const done = () => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			resolve();
		};
		const timer = window.setTimeout(done, 1000);
		window.dispatchEvent(new CustomEvent("a-coder:voice-stop", { detail: { done } }));
	});
}

export async function stopStandaloneVoiceCall(): Promise<void> {
	await stopVoiceCall();
}
