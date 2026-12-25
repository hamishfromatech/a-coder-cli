// Shared JSONL transcript helpers for the session plugin.

/** Text content of a JSONL message row: a plain string or the joined text blocks of a content array. */
export function messageTextOf(value: unknown): string {
	if (value === null || typeof value !== "object") return "";
	const content = (value as { readonly content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			if (part !== null && typeof part === "object" && (part as { readonly type?: unknown }).type === "text") {
				const text = (part as { readonly text?: unknown }).text;
				return typeof text === "string" ? text : "";
			}
			return "";
		})
		.filter((text) => text.length > 0)
		.join("\n");
}
