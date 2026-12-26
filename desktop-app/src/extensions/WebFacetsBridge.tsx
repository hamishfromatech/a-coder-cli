import { useEffect } from "react";
import { useExtensionHost } from "./ExtensionProvider.tsx";
import { WebFacetLoader, type WebFacetClient } from "./web-facets.ts";

/** Keeps plugin web facets loaded from the platform server while the desktop shell is mounted. */
export function WebFacetsBridge({
	intervalMs = 2000,
	client,
}: {
	intervalMs?: number;
	client?: WebFacetClient;
}) {
	const host = useExtensionHost();
	useEffect(() => {
		const loader = new WebFacetLoader(host, client);
		return loader.start(intervalMs);
	}, [host, client, intervalMs]);
	return null;
}
