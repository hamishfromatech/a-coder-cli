// Platform routes used by the Learn panel/tool cards for lesson text, OS open and the active session id.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";

async function learnPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
	const response = await platformRequest<T>("POST", path, body);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		const reason =
			typeof raw === "string"
				? raw
				: raw !== null && typeof raw === "object" && !Array.isArray(raw)
					? ((raw as { readonly message?: unknown; readonly error?: unknown }).message ??
						(raw as { readonly error?: unknown }).error)
					: undefined;
		const text = typeof reason === "string" ? reason.trim() : "";
		throw new Error(text !== "" ? text : `Learn request failed (${response.status})`);
	}
	return response.body;
}

export async function learnReadTextFile(path: string): Promise<string> {
	return (await learnPost<{ readonly content: string }>("/api/learn/read", { path })).content;
}

export async function openLessonInEditor(path: string): Promise<void> {
	await learnPost("/api/learn/open", { path });
}

/** The active platform chat session id (the desktop stores its override in localStorage), or null for the local thread. */
export function learnThreadSessionId(): string | null {
	try {
		return typeof globalThis.localStorage === "undefined"
			? null
			: globalThis.localStorage.getItem("a-coder-platform-chat-session");
	} catch {
		return null;
	}
}
