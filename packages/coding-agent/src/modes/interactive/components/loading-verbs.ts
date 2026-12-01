/**
 * Whimsical loading verbs shown while the model is streaming a reply.
 * Kept lightweight so it can be duplicated in the desktop frontend.
 */
export const LOADING_VERBS = [
	"Flibbertigibbeting",
	"Wibbling",
	"Booping",
	"Honking",
	"Bloviating",
	"Noodling",
	"Smooshing",
	"Marinating",
	"Schlepping",
	"Concocting",
	"Percolating",
	"Combobulating",
	"Razzmatazzing",
	"Vibing",
	"Pondering",
	"Ruminating",
	"Simmering",
	"Brewing",
	"Tinkering",
	"Fermenting",
	"Jiving",
] as const;

let lastVerbIndex = -1;

/**
 * Pick a whimsical verb, avoiding the same one twice in a row. A theme's
 * `spinner.verbs` list wins when present; `LOADING_VERBS` is the fallback.
 */
export function pickLoadingVerb(verbs: readonly string[] = LOADING_VERBS): string {
	if (verbs.length === 0) return pickLoadingVerb();
	let idx = Math.floor(Math.random() * verbs.length);
	if (idx === lastVerbIndex && verbs.length > 1) {
		idx = (idx + 1) % verbs.length;
	}
	lastVerbIndex = idx;
	return verbs[idx];
}

/** Format a verb for the working indicator. */
export function formatLoadingMessage(verb: string, interruptKey?: string): string {
	return interruptKey ? `${verb}… (${interruptKey} to interrupt)` : `${verb}…`;
}
