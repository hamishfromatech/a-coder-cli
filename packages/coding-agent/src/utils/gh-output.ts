/**
 * Reading `gh`'s answers.
 *
 * gh writes colour escapes into its JSON when the environment forces colour (`CLICOLOR_FORCE`, `FORCE_COLOR`) or it
 * thinks a terminal is attached, which it does under a pipe sometimes enough to matter: the JSON then does not
 * parse. Every `gh --json` read goes through here so the stripping happens in one place.
 */

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** gh's output with its colour escapes removed. */
export function plainGh(text: string): string {
	return text.replace(ANSI, "");
}

/** gh's JSON answer, or undefined when what came back is not JSON. */
export function ghJson(text: string): unknown {
	try {
		return JSON.parse(plainGh(text)) as unknown;
	} catch {
		return undefined;
	}
}
