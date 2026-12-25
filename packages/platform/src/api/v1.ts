// A-Coder platform API v1, shared by every host kind (`@earendil-works/a-coder-platform/v1`). Plugins import
// only this module (and one per-kind module) so the server, workers and pages all build against the same host
// surface. The Chord builders are re-exported unchanged; the app's own kinds and registries live here.

import {
	arr as arrSchema,
	defineRegistry,
	local as localContract,
	hostKind as makeHostKind,
	method as methodMember,
	obj as objSchema,
	str as stringSchema,
} from "@earendil-works/chord";

export {
	and,
	arr,
	bool,
	type Ctx,
	constant,
	defineDocument,
	defineFacet,
	defineRegistry,
	defineTable,
	eq,
	evolveTable,
	hostKind,
	int,
	local,
	method,
	obj,
	oneOf,
	opt,
	prefix,
	query,
	remote,
	str,
} from "@earendil-works/chord";
export { AppInfo, Files, WorkerInfo } from "@earendil-works/chord/app";
export type { Context as ChordContext } from "@earendil-works/chord/context";
// Chord's delta, JSON value and watch surfaces for plugin facets: plugins import Chord only through this API.
export { diffRevisions, type Op } from "@earendil-works/chord/delta";
export type { JsonValue } from "@earendil-works/chord/json";
export type { Watchable, WatchCall, WatchEnd, WatchHandle } from "@earendil-works/chord/watch";
export * from "./v1/sessions.ts";
export * from "./v1/things.ts";

/** A session's own worker process: its store, files and durable harness. */
export const Session = makeHostKind("session", { id: stringSchema() });

/** The sections a plugin may add to the app's navigation. Provider: the built-in hello plugin for now. */
export type NavSection = { readonly title: string; readonly path: string };
export const NavSections = defineRegistry<NavSection, readonly NavSection[]>("acoder.nav.sections", {
	version: 1,
});

/** The reach plugin's server object: lets the platform update the HTTP admission guard's allowed hosts. */
export const ReachHost = localContract("acoder.reach.host", {
	version: 1,
	params: {},
	members: {
		allow: methodMember(objSchema({ hosts: arrSchema(stringSchema()) })),
	},
});
