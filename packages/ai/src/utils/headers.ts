import type { ProviderHeaders } from "../types.ts";

export function headersToRecord(headers: Headers): Record<string, string> {
	const result: Record<string, string> = {};
	// forEach exists in both the DOM and undici (Node) Headers typings, unlike
	// entries(), whose availability depends on the resolved @types/node.
	headers.forEach((value, key) => {
		result[key] = value;
	});
	return result;
}

export function providerHeadersToRecord(
	...headerSources: (ProviderHeaders | undefined)[]
): Record<string, string> | undefined {
	const merged = new Map<string, [string, string]>();
	for (const source of headerSources) {
		for (const [name, value] of Object.entries(source ?? {})) {
			const normalizedName = name.toLowerCase();
			merged.delete(normalizedName);
			if (value !== null) merged.set(normalizedName, [name, value]);
		}
	}
	if (merged.size === 0) return undefined;
	const result: Record<string, string> = {};
	for (const [name, value] of merged.values()) result[name] = value;
	return result;
}
