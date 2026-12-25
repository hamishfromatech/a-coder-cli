// Resolving a page route into what the page host draws: a loading/unavailable/failed notice, nothing,
// an app (an extension facet) on the home page or on a target, or a target itself (its settings, a
// named view, or its default content). Missing apps and views redirect to the address without them;
// `/at/…` arrival addresses resolve once and are replaced by the target's own address.

import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import {
	NO_FACE,
	formatRoute,
	homePath,
	parseAddress,
	redirect,
	routeOf,
	targetPath,
	useRoute,
	type Face,
	type Route,
	type Target,
} from "./route.ts";

export interface ResolvedPageTarget {
	readonly target: Target;
	readonly workspace: unknown;
	readonly thing?: unknown;
	/** The target's current address, when it moved or was renamed. */
	readonly canonical?: Target;
}

export type PageResolution<T> =
	| { readonly kind: "loading" }
	| { readonly kind: "unavailable"; readonly why?: string }
	| { readonly kind: "ready"; readonly value: T };

export interface PageHost {
	readonly hasApp: (id: string) => boolean;
	readonly hasView: (id: string) => boolean;
	readonly resolveTarget: (target: Target) => PageResolution<ResolvedPageTarget>;
	readonly appIds?: () => readonly string[];
}

export type TargetFace =
	| { readonly kind: "none" }
	| { readonly kind: "settings" }
	| { readonly kind: "view"; readonly view: string };

export type PageTargetContent =
	| { readonly kind: "none" }
	| { readonly kind: "settings" }
	| { readonly kind: "view"; readonly view: string };

export type PageShown =
	| { readonly kind: "unknown"; readonly raw: string }
	| { readonly kind: "loading" }
	| { readonly kind: "unavailable"; readonly why?: string }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "nothing" }
	| {
			readonly kind: "app";
			readonly app: string;
			readonly target?: ResolvedPageTarget;
			readonly face: Face;
			readonly path: string;
			readonly piece: readonly string[];
			readonly apps: readonly string[];
	  }
	| {
			readonly kind: "target";
			readonly target: ResolvedPageTarget;
			readonly face: TargetFace;
			readonly path: string;
			readonly piece: readonly string[];
			readonly area: "main" | "page";
			readonly content: PageTargetContent;
	  };

export interface PageViewResolution {
	readonly shown: PageShown;
	/** Canonical address to replace the current one with, keeping overlays (from `redirect`). */
	readonly redirect?: string;
}

function targetFace(face: Face): TargetFace {
	if (face.kind === "settings") return { kind: "settings" };
	if (face.kind === "view") return { kind: "view", view: face.view };
	return { kind: "none" };
}

function targetContent(face: TargetFace): PageTargetContent {
	if (face.kind === "settings") return { kind: "settings" };
	if (face.kind === "view") return { kind: "view", view: face.view };
	return { kind: "none" };
}

function readyTarget(
	host: PageHost,
	route: Extract<Route, { kind: "target" | "at" }>,
): PageViewResolution {
	const resolution = host.resolveTarget(route.target);
	if (resolution.kind === "loading") return { shown: { kind: "loading" } };
	if (resolution.kind === "unavailable") return { shown: { kind: "unavailable", ...(resolution.why !== undefined ? { why: resolution.why } : {}) } };
	const resolved = resolution.value;
	const face = targetFace(route.face);
	const apps = host.appIds?.() ?? [];
	const canonicalTarget = resolved.canonical ?? resolved.target;
	const targetChanged = formatRoute({ kind: "target", target: canonicalTarget, face: NO_FACE, piece: [] }) !== formatRoute({ kind: "target", target: route.target, face: NO_FACE, piece: [] });

	if (route.face.kind === "app") {
		const app = route.face.app;
		if (!host.hasApp(app)) {
			// Missing apps leave the target address itself (with its piece), keeping overlays.
			return {
				shown: { kind: "loading" },
				redirect: targetPath(canonicalTarget, NO_FACE, route.piece),
			};
		}
		const path = targetPath(canonicalTarget, NO_FACE, route.piece);
		if (route.kind === "at" || targetChanged) {
			return {
				shown: {
					kind: "app",
					app,
					target: { ...resolved, target: canonicalTarget },
					face: route.face,
					path,
					piece: route.piece,
					apps,
				},
				redirect: targetPath(canonicalTarget, route.face, route.piece),
			};
		}
		return {
			shown: {
				kind: "app",
				app,
				target: resolved,
				face: route.face,
				path,
				piece: route.piece,
				apps,
			},
		};
	}

	if (route.face.kind === "view") {
		const view = route.face.view;
		if (!host.hasView(view)) {
			return {
				shown: { kind: "loading" },
				redirect: targetPath(canonicalTarget, NO_FACE, route.piece),
			};
		}
		const path = targetPath(canonicalTarget, route.face, route.piece);
		if (route.kind === "at" || targetChanged) {
			const faceTarget = targetFace(route.face);
			return {
				shown: {
					kind: "target",
					target: { ...resolved, target: canonicalTarget },
					face: faceTarget,
					path,
					piece: route.piece,
					area: route.kind === "at" ? "page" : "main",
					content: targetContent(faceTarget),
				},
				redirect: targetPath(canonicalTarget, route.face, route.piece),
			};
		}
		const faceTarget = targetFace(route.face);
		return {
			shown: {
				kind: "target",
				target: resolved,
				face: faceTarget,
				path,
				piece: route.piece,
				area: "main",
				content: targetContent(faceTarget),
			},
		};
	}

	const path = targetPath(canonicalTarget, route.face, route.piece);
	if (route.kind === "at" || targetChanged) {
		return {
			shown: {
				kind: "target",
				target: { ...resolved, target: canonicalTarget },
				face,
				path,
				piece: route.piece,
				area: route.kind === "at" ? "page" : "main",
				content: targetContent(face),
			},
			redirect: targetPath(canonicalTarget, route.face, route.piece),
		};
	}
	return {
		shown: {
			kind: "target",
			target: resolved,
			face,
			path,
			piece: route.piece,
			area: "main",
			content: targetContent(face),
		},
	};
}

/** Resolve a route against the page host; pure, no history mutations. */
export function resolvePageView(host: PageHost, route: Route): PageViewResolution {
	const apps = host.appIds?.() ?? [];
	switch (route.kind) {
		case "unknown":
			return { shown: { kind: "unknown", raw: route.raw } };
		case "home": {
			if (route.app !== undefined) {
				if (!host.hasApp(route.app)) {
					return { shown: { kind: "loading" }, redirect: homePath(route.piece) };
				}
				const path = formatRoute(route);
				return {
					shown: {
						kind: "app",
						app: route.app,
						face: { kind: "app", app: route.app },
						path,
						piece: route.piece,
						apps,
					},
				};
			}
			if (route.view !== undefined) {
				const view = route.view;
				if (!host.hasView(view)) {
					return { shown: { kind: "loading" }, redirect: homePath(route.piece) };
				}
				return {
					shown: {
						kind: "target",
						target: { target: { kind: "workspace", path: [] }, workspace: undefined },
						face: { kind: "view", view },
						path: formatRoute(route),
						piece: route.piece,
						area: "page",
						content: { kind: "view", view },
					},
				};
			}
			if (route.piece.length > 0) return { shown: { kind: "nothing" } };
			return { shown: { kind: "nothing" } };
		}
		case "target":
		case "at":
			return readyTarget(host, route);
	}
}

const PageHostContext = createContext<PageHost | undefined>(undefined);

export function PageHostProvider(props: { readonly host: PageHost; readonly children: ReactNode }): ReactNode {
	return <PageHostContext.Provider value={props.host}>{props.children}</PageHostContext.Provider>;
}

export function usePageHost(): PageHost {
	const host = useContext(PageHostContext);
	if (host === undefined) throw new Error("usePageHost must be used inside a PageHostProvider");
	return host;
}

/**
 * Resolve the current route against the host and follow canonical addresses (`/at/` arrivals, moved
 * targets, missing apps/views) by replacing the address in place. While the next page is loading the
 * previous app page stays drawn, so route changes do not flash a loading notice.
 */
export function usePageView(hostOverride?: PageHost): PageShown {
	const contextHost = useContext(PageHostContext);
	const host = hostOverride ?? contextHost;
	if (host === undefined) throw new Error("usePageView must be used inside a PageHostProvider or given a host");
	const route = useRoute();
	const resolution = resolvePageView(host, route);
	const target = resolution.redirect;
	useEffect(() => {
		if (target !== undefined) redirect(target);
	}, [target]);
	const previous = useRef<PageShown | undefined>(undefined);
	const shown = resolution.shown;
	if (shown.kind === "loading" && previous.current?.kind === "app" && resolution.redirect === undefined) {
		return previous.current;
	}
	if (shown.kind !== "loading") previous.current = shown;
	return shown;
}

/** Parse an address string and resolve it against the host without touching history (tests, SSR). */
export function pageViewAt(host: PageHost, address: string): PageViewResolution {
	return resolvePageView(host, routeOf(parseAddress(address)));
}
