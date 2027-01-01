/**
 * Who reports to whom: the family of a session.
 *
 * A session's `parentId` is its one link, and it is about reporting, not about where the session works. An agent
 * is a session whose parent is set; agents may own agents at any depth, so every question here is about a tree.
 * Pure and side-effect free: callers hand it the sessions they have (id and parent) and get nodes back.
 *
 * Every walk is cycle-safe — an id is visited once, whatever the links say — because a bad link should not hang a
 * listing.
 */

export type FamilyLink = {
	readonly id: string;
	readonly parentId?: string;
};

function index(nodes: readonly FamilyLink[]): Map<string, FamilyLink> {
	return new Map(nodes.map((node) => [node.id, node]));
}

/** The sessions `id` reports to, nearest first; empty when `id` is unknown. A link to a session that is not in
 * `nodes` ends the chain there rather than failing the whole walk. */
export function ancestorsOf(nodes: readonly FamilyLink[], id: string): FamilyLink[] {
	const byId = index(nodes);
	const chain: FamilyLink[] = [];
	const seen = new Set<string>();
	let current: string | undefined = id;
	while (current !== undefined && !seen.has(current)) {
		seen.add(current);
		const node = byId.get(current);
		// A link to a session that is not in `nodes` ends the chain here; what was walked is still the answer.
		if (node === undefined) break;
		chain.unshift(node);
		current = node.parentId;
	}
	return chain;
}

/** The sessions directly under `id`, in the order they were given. */
export function childrenOf(nodes: readonly FamilyLink[], id: string): FamilyLink[] {
	return nodes.filter((node) => node.parentId === id);
}

/** `id` itself and every session under it at any depth, root first; empty when `id` is unknown. */
export function subtreeOf(nodes: readonly FamilyLink[], id: string): FamilyLink[] {
	const byId = index(nodes);
	const found: FamilyLink[] = [];
	const seen = new Set<string>();
	const walk = (current: string): void => {
		if (seen.has(current)) return;
		const node = byId.get(current);
		if (node === undefined) return;
		seen.add(current);
		found.push(node);
		for (const child of childrenOf(nodes, current)) walk(child.id);
	};
	walk(id);
	return found;
}

/** Whether `candidate` is `ancestor` itself, or lies under it at any depth. */
export function isWithin(nodes: readonly FamilyLink[], candidate: string, ancestor: string): boolean {
	return ancestorsOf(nodes, candidate).some((node) => node.id === ancestor);
}
