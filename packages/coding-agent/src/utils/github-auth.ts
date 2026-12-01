/**
 * GitHub API credentials for the release/update requests this CLI makes.
 *
 * `scripts/verify-release.mjs` carries the same two helpers because that gate
 * must run on a fresh checkout with node builtins only (no install, no TS
 * loader), so it cannot import from the package source. Keep the two in step:
 * the token order, the api.github.com-only rule, and the header name are the
 * contract.
 */

/** The GitHub token from the environment, if any. Never logged. */
export function githubToken(env: NodeJS.ProcessEnv = process.env): string {
	return env.GH_TOKEN || env.GITHUB_TOKEN || "";
}

/**
 * Authorization header for a GitHub API request. Only api.github.com gets the
 * token: the npm registry and raw.githubusercontent.com must never see it.
 */
export function authHeaders(url: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const token = githubToken(env);
	if (!token) return {};
	let host: string;
	try {
		host = new URL(url).hostname;
	} catch {
		return {};
	}
	return host === "api.github.com" ? { Authorization: `Bearer ${token}` } : {};
}
