// Connection mode for a local A-Coder platform server.
//
// The Tauri layer resolves `<dataDir>/server.json` + the owner token (or
// `ACODER_SERVER_URL` for the URL) and proxies authenticated JSON calls, so the
// webview never needs loopback CORS access or the token itself.

import { invoke } from "@tauri-apps/api/core";
import { reportPlatformConnection } from "../stores/platform-connection-store";

export interface PlatformLastApply {
	readonly seq?: number;
	readonly at?: string;
	readonly trigger?: string;
	readonly restartNeeded?: readonly string[];
	readonly switches?: {
		readonly off?: readonly string[];
		readonly on?: readonly string[];
		readonly required?: readonly string[];
	};
	readonly steps?: readonly { readonly name?: string; readonly hosts?: readonly unknown[] }[];
}

export interface PlatformInfo {
	readonly found: boolean;
	readonly dataDir: string;
	readonly url?: string | null;
	readonly healthy: boolean;
	readonly error?: string | null;
	readonly lastApply?: PlatformLastApply | null;
}

export interface PlatformResponse<T = unknown> {
	readonly status: number;
	readonly body: T;
}

export interface PlatformWorkspace {
	readonly id: string;
	readonly kind: string;
	readonly name: string;
	readonly parent: string;
	readonly path: string;
	readonly private: boolean;
	readonly createdAt: number;
	/** Working directory for coding workspaces (empty when none). */
	readonly cwd?: string;
	/** Archived workspaces stay in the tree but leave the default listings. */
	readonly archived?: boolean;
}

export interface PlatformTranscriptRow {
	readonly role: string;
	readonly text: string;
}

export interface PlatformTurnResult {
	readonly reply: string;
	readonly messages: number;
	readonly sessionFile: string;
}

export interface PlatformEventRow {
	readonly seq: number;
	readonly event: string;
}

export interface PlatformSessionSummary {
	readonly id: string;
	readonly sessionFile: string;
	readonly name: string;
	readonly cwd: string;
	readonly createdAt: string;
	readonly updatedAt: number;
	readonly messageCount: number;
	/** Epoch ms of the newest assistant answer in the transcript (0 when there is none). */
	readonly answeredAt?: number;
	/** Epoch ms of the newest answer the owner has marked as read; absent means no read mark stored. */
	readonly readAt?: number;
	readonly workspaceId?: string;
	readonly workspaceName?: string;
}

export interface PlatformReadResult {
	readonly id: string;
	readonly answeredAt: number;
	/** Stored read mark after the call, or null when none is stored. */
	readonly readAt: number | null;
	readonly unread: boolean;
}

/**
 * Mark a platform session as read at `at` (epoch ms), or at its newest answer when omitted. Read marks only
 * rise: the server keeps the larger of the stored mark and the requested time.
 */
export async function platformMarkRead(sessionId: string, at?: number): Promise<PlatformReadResult> {
	return await expectOk(
		await platformRequest<PlatformReadResult>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/read`, at === undefined ? {} : { at }),
	);
}

export interface PlatformApproval {
	readonly id: string;
	readonly toolName: string;
	readonly reason: string;
	/** Tool arguments as a JSON string. */
	readonly args: string;
	/** PermissionPreview JSON for edit/write calls. */
	readonly preview?: string | null;
	/** Workflow approval info JSON for run_workflow calls. */
	readonly workflow?: string | null;
}

export interface PlatformSessionStatus {
	readonly loaded: boolean;
	readonly sessionFile: string;
	readonly cwd: string;
	readonly messages: number;
	readonly streaming: boolean;
	readonly model: string;
	readonly thinkingLevel?: string;
	readonly thinkingLevels?: readonly string[];
}

export async function platformInfo(): Promise<PlatformInfo> {
	return await invoke<PlatformInfo>("platform_info");
}

/** Turn reqwest's raw connection-refused failure into an actionable offline message. */
function normalizePlatformError(error: unknown): unknown {
	const message = error instanceof Error ? error.message : String(error);
	if (/error sending request for url|connection refused|connect error/i.test(message)) {
		return new Error("Platform server is not running. Start it with `a-coder server`.");
	}
	return error;
}

/** Raw authenticated request to the loopback platform server (proxied by Rust). */
export async function platformRequest<T = unknown>(
	method: string,
	path: string,
	body?: unknown,
): Promise<PlatformResponse<T>> {
	try {
		const response = await invoke<PlatformResponse<T>>("platform_request", {
			args: {
				method,
				path,
				...(body === undefined ? {} : { body }),
			},
		});
		reportPlatformConnection(true);
		return response;
	} catch (error) {
		// The Rust proxy only rejects when it cannot reach or authenticate to the server.
		reportPlatformConnection(false);
		throw normalizePlatformError(error);
	}
}

export interface PlatformBytesResponse {
	readonly status: number;
	readonly mime: string;
	readonly bytes: Uint8Array;
	readonly text?: string;
}

interface RawPlatformBytesResponse {
	readonly status: number;
	readonly mime: string;
	readonly data: string | null;
	readonly text: string | null;
}

function decodeBase64(value: string): Uint8Array {
	if (typeof atob === "function") {
		const binary = atob(value);
		const bytes = new Uint8Array(binary.length);
		for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
		return bytes;
	}
	return new Uint8Array(Buffer.from(value, "base64"));
}

/** Authenticated raw bytes request through the Rust proxy (used for media/file previews). */
export async function platformRequestBytes(method: string, path: string): Promise<PlatformBytesResponse> {
	try {
		const response = await invoke<RawPlatformBytesResponse>("platform_request_bytes", {
			args: { method, path },
		});
		reportPlatformConnection(true);
		return {
			status: response.status,
			mime: response.mime,
			bytes: response.data === null ? new Uint8Array() : decodeBase64(response.data),
			...(response.text === null ? {} : { text: response.text }),
		};
	} catch (error) {
		reportPlatformConnection(false);
		throw normalizePlatformError(error);
	}
}

/** Whether the server is known to be unreachable (so platform chat falls back to the legacy engine). */
export function platformUnavailable(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return (
		message.includes("no platform server found") ||
		message.includes("platform request failed") ||
		message.includes("Platform server is not running") ||
		message.includes("could not read owner token") ||
		message.includes("server is not answering")
	);
}

function errorMessageOf(body: unknown): string | undefined {
	if (body !== null && typeof body === "object" && !Array.isArray(body)) {
		const record = body as { readonly message?: unknown; readonly error?: unknown };
		if (typeof record.message === "string" && record.message.length > 0) return record.message;
		if (typeof record.error === "string" && record.error.length > 0) return record.error;
		if (record.error !== null && typeof record.error === "object") {
			const nested = record.error as { readonly message?: unknown };
			if (typeof nested.message === "string" && nested.message.length > 0) return nested.message;
		}
	}
	return undefined;
}

async function expectOk<T>(response: PlatformResponse<T>): Promise<T> {
	if (response.status >= 200 && response.status < 300) return response.body;
	const message = errorMessageOf(response.body);
	throw new Error(message ?? `platform server answered ${response.status}`);
}

export async function platformHealth(): Promise<boolean> {
	const response = await platformRequest<{ readonly ok?: boolean }>("GET", "/health");
	return response.status >= 200 && response.status < 300 && response.body?.ok !== false;
}

export interface PlatformWorkspacesQuery {
	readonly parent?: string;
	readonly includeArchived?: boolean;
	readonly q?: string;
}

export async function platformWorkspaces(query?: PlatformWorkspacesQuery): Promise<PlatformWorkspace[]> {
	const search: string[] = [];
	if (query?.parent !== undefined) search.push(`parent=${encodeURIComponent(query.parent)}`);
	if (query?.includeArchived === true) search.push("includeArchived=1");
	if (query?.q !== undefined && query.q !== "") search.push(`q=${encodeURIComponent(query.q)}`);
	const suffix = search.length === 0 ? "" : `?${search.join("&")}`;
	return await expectOk(await platformRequest<PlatformWorkspace[]>("GET", `/api/things/workspaces${suffix}`));
}

export async function platformSessionStatus(sessionId: string): Promise<PlatformSessionStatus> {
	return await expectOk(
		await platformRequest<PlatformSessionStatus>("GET", `/api/sessions/${encodeURIComponent(sessionId)}`),
	);
}

export async function platformTranscript(sessionId: string): Promise<PlatformTranscriptRow[]> {
	return await expectOk(
		await platformRequest<PlatformTranscriptRow[]>(
			"GET",
			`/api/sessions/${encodeURIComponent(sessionId)}/transcript`,
		),
	);
}

export async function platformEvents(sessionId: string, after = 0): Promise<PlatformEventRow[]> {
	return await expectOk(
		await platformRequest<PlatformEventRow[]>(
			"GET",
			`/api/sessions/${encodeURIComponent(sessionId)}/events?after=${after}`,
		),
	);
}

/** The session's live state: the whole bounded event log and the pending approvals. */
export interface PlatformLive {
	/** Highest event sequence assigned so far; the events array is the whole bounded log, not only rows after `after`. */
	readonly seq: number;
	readonly events: PlatformEventRow[];
	readonly approvals: PlatformApproval[];
}

/**
 * Reads the session's live state, or holds until its seq leaves `after` when `waitMs > 0` (a new event or an
 * approvals change woke it; the wait elapsed; or the worker went away). The answer is always the whole snapshot.
 */
export async function platformLive(sessionId: string, after = 0, waitMs = 0): Promise<PlatformLive> {
	return await expectOk(
		await platformRequest<PlatformLive>(
			"GET",
			`/api/sessions/${encodeURIComponent(sessionId)}/live?after=${after}&wait=${waitMs}`,
		),
	);
}

export async function platformSessions(): Promise<PlatformSessionSummary[]> {
	return await expectOk(await platformRequest<PlatformSessionSummary[]>("GET", "/api/sessions"));
}

export async function platformApprovals(sessionId: string): Promise<PlatformApproval[]> {
	return await expectOk(
		await platformRequest<PlatformApproval[]>(
			"GET",
			`/api/sessions/${encodeURIComponent(sessionId)}/approvals`,
		),
	);
}

export async function platformRespondApproval(
	sessionId: string,
	approvalId: string,
	allow: boolean,
	acceptedHunks?: readonly string[],
): Promise<{ readonly resolved: boolean }> {
	return await expectOk(
		await platformRequest<{ readonly resolved: boolean }>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}/respond`,
			{ allow, ...(acceptedHunks === undefined ? {} : { acceptedHunks }) },
		),
	);
}

export async function platformRenameSession(
	sessionId: string,
	name: string,
): Promise<{ readonly renamed: boolean; readonly id: string; readonly name: string }> {
	return await expectOk(
		await platformRequest<{ readonly renamed: boolean; readonly id: string; readonly name: string }>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/rename`,
			{ name },
		),
	);
}

export async function platformDeleteSession(sessionId: string): Promise<{ readonly deleted: boolean; readonly id: string }> {
	return await expectOk(
		await platformRequest<{ readonly deleted: boolean; readonly id: string }>(
			"DELETE",
			`/api/sessions/${encodeURIComponent(sessionId)}`,
		),
	);
}

export async function platformPrepareSession(
	sessionId: string,
	options: { readonly cwd?: string; readonly workspaceId?: string },
): Promise<{ readonly prepared: boolean; readonly id: string; readonly cwd?: string; readonly workspaceId?: string }> {
	return await expectOk(
		await platformRequest<{
			readonly prepared: boolean;
			readonly id: string;
			readonly cwd?: string;
			readonly workspaceId?: string;
		}>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/prepare`, options),
	);
}

export interface PlatformAttachment {
	readonly mimeType: string;
	readonly data: string;
	readonly name?: string;
}

export async function platformTurn(
	sessionId: string,
	prompt: string,
	attachments?: readonly PlatformAttachment[],
): Promise<PlatformTurnResult> {
	return await expectOk(
		await platformRequest<PlatformTurnResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/turn`,
			attachments === undefined || attachments.length === 0 ? { prompt } : { prompt, attachments },
		),
	);
}

export interface PlatformModelResult {
	readonly model: string;
	readonly thinkingLevel: string;
	readonly thinkingLevels: readonly string[];
}

export async function platformSessionModel(
	sessionId: string,
	provider: string,
	id: string,
): Promise<PlatformModelResult> {
	return await expectOk(
		await platformRequest<PlatformModelResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/model`,
			{ provider, id },
		),
	);
}

export interface PlatformThinkingLevelResult {
	readonly level: string;
	readonly levels: readonly string[];
}

export async function platformSessionSetThinkingLevel(
	sessionId: string,
	level: string,
): Promise<PlatformThinkingLevelResult> {
	return await expectOk(
		await platformRequest<PlatformThinkingLevelResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/thinking-level`,
			{ level },
		),
	);
}

export interface PlatformRewindResult {
	readonly text: string;
	readonly messages: number;
}

export async function platformRewind(sessionId: string, ordinal: number): Promise<PlatformRewindResult> {
	return await expectOk(
		await platformRequest<PlatformRewindResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/rewind`,
			{ ordinal },
		),
	);
}

export interface PlatformCompactResult {
	readonly status: string;
	readonly entryId?: string;
	readonly submissionId?: string;
}

export async function platformCompact(sessionId: string, instructions?: string): Promise<PlatformCompactResult> {
	return await expectOk(
		await platformRequest<PlatformCompactResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/compact`,
			instructions === undefined ? {} : { instructions },
		),
	);
}

/** Aborts the platform session's running compaction; false when nothing was cancelling. */
export async function platformCancelCompaction(sessionId: string): Promise<boolean> {
	const result = await expectOk<{ readonly cancelled: boolean }>(
		await platformRequest<{ readonly cancelled: boolean }>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/cancel-compaction`,
			{},
		),
	);
	return result.cancelled;
}

export interface PlatformCompactionRetry {
	readonly from: number;
	readonly at: number;
	readonly error: string;
}

export interface PlatformCompactionRow {
	readonly taskId: string;
	readonly trigger: string;
	readonly blocking: boolean;
	readonly attempt: number;
	readonly retry?: PlatformCompactionRetry;
}

export interface PlatformCompactionFailure {
	readonly taskId: string;
	readonly trigger: string;
	readonly error: string;
}

export interface PlatformSessionInfo {
	readonly model: string;
	readonly cwd: string;
	readonly entries: number;
	readonly input: number;
	readonly output: number;
	readonly totalTokens: number;
	readonly cost: number;
	readonly compaction: PlatformCompactionRow[];
	readonly compactionFailure?: PlatformCompactionFailure;
}

export async function platformSessionInfo(sessionId: string): Promise<PlatformSessionInfo> {
	return await expectOk(
		await platformRequest<PlatformSessionInfo>("GET", `/api/sessions/${encodeURIComponent(sessionId)}/info`),
	);
}

export interface PlatformSessionEntry {
	readonly id: string;
	readonly kind: string;
	readonly text: string;
}

export interface PlatformEntriesQuery {
	readonly minEntry?: number;
	readonly maxEntry?: number;
	readonly order?: "ascending" | "descending";
	readonly limit?: number;
}

export interface PlatformEntriesPage {
	/** Entries oldest first within the page. */
	readonly items: PlatformSessionEntry[];
	/** Whether more entries exist past this page in the requested scan order. */
	readonly more: boolean;
}

export async function platformEntries(sessionId: string, query: PlatformEntriesQuery = {}): Promise<PlatformEntriesPage> {
	const params = new URLSearchParams();
	for (const name of ["minEntry", "maxEntry", "order", "limit"] as const) {
		const value = query[name];
		if (value !== undefined) params.set(name, String(value));
	}
	const suffix = params.size === 0 ? "" : `?${params.toString()}`;
	return await expectOk(
		await platformRequest<PlatformEntriesPage>(
			"GET",
			`/api/sessions/${encodeURIComponent(sessionId)}/entries${suffix}`,
		),
	);
}

export interface PlatformSearchHit {
	readonly sessionId: string;
	readonly sessionName?: string;
	readonly workspaceId?: string;
	readonly workspaceName?: string;
	readonly line: number;
	readonly role: string;
	readonly timestamp?: string;
	readonly text: string;
	readonly snippet: string;
}

export interface PlatformSearchPage {
	readonly query: string;
	readonly hits: PlatformSearchHit[];
	readonly more: boolean;
}

export interface PlatformSearchOptions {
	readonly limit?: number;
	readonly session?: string;
	readonly workspace?: string;
}

/** Search the server-side SQLite transcript index across sessions. */
export async function platformSearch(query: string, options: PlatformSearchOptions = {}): Promise<PlatformSearchPage> {
	const params = new URLSearchParams({ q: query });
	if (options.limit !== undefined) params.set("limit", String(options.limit));
	if (options.session !== undefined) params.set("session", options.session);
	if (options.workspace !== undefined) params.set("workspace", options.workspace);
	return await expectOk(await platformRequest<PlatformSearchPage>("GET", `/api/search?${params.toString()}`));
}

export type PlatformDeliveryMode = "steer" | "followUp" | "reject";

export interface PlatformDeliverResult {
	readonly delivered: boolean;
	readonly id?: string;
}

export async function platformDeliver(
	sessionId: string,
	prompt: string,
	mode: PlatformDeliveryMode,
	attachments?: readonly PlatformAttachment[],
): Promise<PlatformDeliverResult> {
	return await expectOk(
		await platformRequest<PlatformDeliverResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/deliver`,
			attachments === undefined || attachments.length === 0 ? { prompt, mode } : { prompt, mode, attachments },
		),
	);
}

export interface PlatformThing {
	readonly id: string;
	readonly workspace: string;
	readonly kind: string;
	readonly name: string;
	/** Kind-specific JSON, as a string. */
	readonly data: string;
	readonly createdBy: string;
	readonly createdAt: number;
}

export interface PlatformThingTick {
	readonly id: string;
	readonly label: string;
	readonly atLeast: string;
	readonly for: string;
}

export interface PlatformThingKind {
	readonly name: string;
	readonly title: string;
	readonly workspace: boolean;
	readonly leaf: boolean;
	readonly agent: boolean;
	readonly ticks: readonly PlatformThingTick[];
}

export async function platformThingKinds(): Promise<PlatformThingKind[]> {
	return await expectOk(await platformRequest<PlatformThingKind[]>("GET", "/api/things/kinds"));
}

export async function platformWorkspaceThings(workspaceId: string, q?: string): Promise<PlatformThing[]> {
	const query = q === undefined || q === "" ? "" : `?q=${encodeURIComponent(q)}`;
	return await expectOk(
		await platformRequest<PlatformThing[]>(
			"GET",
			`/api/things/workspaces/${encodeURIComponent(workspaceId)}/things${query}`,
		),
	);
}

export async function platformCreateWorkspace(input: {
	readonly kind: string;
	readonly name: string;
	readonly parent?: string;
	readonly private?: boolean;
	readonly cwd?: string;
}): Promise<{ readonly id: string }> {
	return await expectOk(await platformRequest<{ readonly id: string }>("POST", "/api/things/workspaces", input));
}

export async function platformRenameWorkspace(id: string, name: string): Promise<void> {
	await expectOk(
		await platformRequest("PATCH", `/api/things/workspaces/${encodeURIComponent(id)}`, { name }),
	);
}

export async function platformArchiveWorkspace(id: string, archived: boolean): Promise<void> {
	await expectOk(
		await platformRequest("POST", `/api/things/workspaces/${encodeURIComponent(id)}/archive`, { archived }),
	);
}

export async function platformMoveWorkspace(id: string, parent?: string): Promise<void> {
	await expectOk(
		await platformRequest("POST", `/api/things/workspaces/${encodeURIComponent(id)}/move`, {
			...(parent === undefined ? {} : { parent }),
		}),
	);
}

export async function platformDeleteWorkspace(id: string): Promise<void> {
	await expectOk(await platformRequest("DELETE", `/api/things/workspaces/${encodeURIComponent(id)}`));
}

export interface PlatformRoleRow {
	readonly at: string;
	readonly party: string;
	readonly role: string;
}

export async function platformRoles(workspaceId: string): Promise<PlatformRoleRow[]> {
	return await expectOk(
		await platformRequest<PlatformRoleRow[]>(
			"GET",
			`/api/things/workspaces/${encodeURIComponent(workspaceId)}/roles`,
		),
	);
}

export async function platformSetRole(workspaceId: string, party: string, role: string): Promise<void> {
	await expectOk(
		await platformRequest("POST", `/api/things/workspaces/${encodeURIComponent(workspaceId)}/roles`, {
			party,
			role,
		}),
	);
}

export async function platformCreateThing(
	workspaceId: string,
	input: { readonly kind: string; readonly name: string; readonly data?: string },
): Promise<{ readonly id: string }> {
	return await expectOk(
		await platformRequest<{ readonly id: string }>(
			"POST",
			`/api/things/workspaces/${encodeURIComponent(workspaceId)}/things`,
			{ data: "{}", ...input },
		),
	);
}

export async function platformUpdateThing(
	id: string,
	input: { readonly name?: string; readonly data?: string },
): Promise<void> {
	await expectOk(await platformRequest("PATCH", `/api/things/things/${encodeURIComponent(id)}`, input));
}

export async function platformDeleteThing(id: string): Promise<void> {
	await expectOk(await platformRequest("DELETE", `/api/things/things/${encodeURIComponent(id)}`));
}

export async function platformMoveThing(id: string, workspaceId: string): Promise<void> {
	await expectOk(
		await platformRequest("POST", `/api/things/things/${encodeURIComponent(id)}/move`, {
			workspace: workspaceId,
		}),
	);
}

export interface PlatformRecordRow {
	readonly id: string;
	readonly at: string;
	readonly party: string;
	readonly action: string;
	readonly detail: string;
	readonly createdAt: number;
}

export async function platformThingRecords(at: string): Promise<PlatformRecordRow[]> {
	return await expectOk(
		await platformRequest<PlatformRecordRow[]>("GET", `/api/things/${encodeURIComponent(at)}/records`),
	);
}

export async function platformAddRecord(
	at: string,
	input: { readonly action: string; readonly detail?: string },
): Promise<{ readonly id: string }> {
	return await expectOk(
		await platformRequest<{ readonly id: string }>("POST", `/api/things/${encodeURIComponent(at)}/records`, input),
	);
}

export interface PlatformWebFacet {
	readonly name: string;
	readonly digest: string;
	readonly css?: string;
}

export interface PlatformWebFacetManifest {
	readonly version: string;
	readonly plugins: readonly PlatformWebFacet[];
}

export interface PlatformWebFacetScript {
	readonly name: string;
	readonly digest: string;
	readonly source: string;
}

/** The plugin web facets the platform server currently publishes. */
export async function platformWebFacets(): Promise<PlatformWebFacetManifest> {
	return await expectOk(await platformRequest<PlatformWebFacetManifest>("GET", "/api/web/facets"));
}

/** One published plugin web facet script by content digest. */
export async function platformWebFacetScript(name: string, digest: string): Promise<PlatformWebFacetScript> {
	return await expectOk(
		await platformRequest<PlatformWebFacetScript>(
			"GET",
			`/api/web/facets/${encodeURIComponent(name)}/${encodeURIComponent(digest)}`,
		),
	);
}

export interface PlatformWidgetSummary {
	readonly id: string;
	readonly workspace: string;
	readonly name: string;
	readonly currentVersion: number;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface PlatformWidgetVersionItem {
	readonly version: number;
	readonly writtenAt: number;
	readonly writtenBy?: string;
}

export interface PlatformWidgetDetail {
	readonly widget: PlatformWidgetSummary;
	readonly version: number;
	readonly writtenAt: number;
	readonly html: string;
	readonly versions: readonly PlatformWidgetVersionItem[];
}

export interface PlatformWidgetFrame {
	readonly widget: PlatformWidgetSummary;
	readonly version: number;
	readonly writtenAt: number;
	readonly html: string;
	readonly csp: string;
}

export interface PlatformWidgetState {
	readonly revision: number;
	readonly state: unknown;
}

export interface PlatformWidgetErrorReport {
	readonly kind: string;
	readonly text: string;
	readonly at: number;
}

export interface PlatformWidgetErrors {
	readonly version: number;
	readonly errors: readonly PlatformWidgetErrorReport[];
}

export async function platformWidgets(workspace?: string): Promise<PlatformWidgetSummary[]> {
	const suffix = workspace === undefined || workspace === "" ? "" : `?workspace=${encodeURIComponent(workspace)}`;
	return await expectOk(await platformRequest<PlatformWidgetSummary[]>("GET", `/api/widgets${suffix}`));
}

export async function platformCreateWidget(input: {
	readonly workspace: string;
	readonly name: string;
	readonly html: string;
}): Promise<{ readonly widget: PlatformWidgetSummary; readonly version: number }> {
	return await expectOk(await platformRequest("POST", "/api/widgets", input));
}

export async function platformGetWidget(id: string, version?: number): Promise<PlatformWidgetDetail> {
	const suffix = version === undefined ? "" : `?version=${version}`;
	return await expectOk(
		await platformRequest<PlatformWidgetDetail>("GET", `/api/widgets/${encodeURIComponent(id)}${suffix}`),
	);
}

export async function platformUpdateWidget(
	id: string,
	input: { readonly name?: string; readonly html?: string; readonly edits?: readonly { readonly old: string; readonly new: string }[] },
): Promise<{ readonly widget: PlatformWidgetSummary; readonly version: number }> {
	return await expectOk(await platformRequest("PUT", `/api/widgets/${encodeURIComponent(id)}`, input));
}

export async function platformDeleteWidget(id: string): Promise<{ readonly deleted: boolean }> {
	return await expectOk(await platformRequest("DELETE", `/api/widgets/${encodeURIComponent(id)}`));
}

export async function platformWidgetVersions(id: string): Promise<PlatformWidgetVersionItem[]> {
	return await expectOk(
		await platformRequest<PlatformWidgetVersionItem[]>("GET", `/api/widgets/${encodeURIComponent(id)}/versions`),
	);
}

export async function platformWidgetVersion(id: string, version: number): Promise<{ readonly version: number; readonly writtenAt: number; readonly html: string }> {
	return await expectOk(
		await platformRequest("GET", `/api/widgets/${encodeURIComponent(id)}/versions/${version}`),
	);
}

export async function platformWidgetFrame(id: string, version?: number): Promise<PlatformWidgetFrame> {
	const suffix = version === undefined ? "" : `?version=${version}`;
	return await expectOk(
		await platformRequest<PlatformWidgetFrame>("GET", `/api/widgets/${encodeURIComponent(id)}/frame${suffix}`),
	);
}

export async function platformWidgetState(id: string): Promise<PlatformWidgetState> {
	return await expectOk(await platformRequest<PlatformWidgetState>("GET", `/api/widgets/${encodeURIComponent(id)}/state`));
}

export async function platformWidgetChangeState(id: string, ops: readonly unknown[]): Promise<PlatformWidgetState> {
	return await expectOk(await platformRequest<PlatformWidgetState>("POST", `/api/widgets/${encodeURIComponent(id)}/state`, { ops }));
}

export async function platformWidgetErrors(id: string): Promise<PlatformWidgetErrors> {
	return await expectOk(await platformRequest<PlatformWidgetErrors>("GET", `/api/widgets/${encodeURIComponent(id)}/errors`));
}

export async function platformWidgetReportError(
	id: string,
	input: { readonly version?: number; readonly kind: string; readonly text: string },
): Promise<PlatformWidgetErrors> {
	return await expectOk(await platformRequest<PlatformWidgetErrors>("POST", `/api/widgets/${encodeURIComponent(id)}/errors`, input));
}

export interface PlatformDocumentSummary {
	readonly id: string;
	readonly workspace: string;
	readonly name: string;
	readonly revision: number;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface PlatformDocumentComment {
	readonly id: string;
	readonly doc: string;
	readonly author: string;
	readonly body: string;
	readonly anchor: string;
	readonly resolved: boolean;
	readonly createdAt: number;
}

export interface PlatformDocumentDetail {
	readonly document: PlatformDocumentSummary;
	readonly text: string;
	readonly revision: number;
	readonly comments: readonly PlatformDocumentComment[];
}

export interface PlatformPresencePerson {
	readonly client: string;
	readonly name: string;
	readonly cursor: unknown;
	readonly selection: unknown;
	readonly updatedAt: number;
}

export interface PlatformPresence {
	readonly people: readonly PlatformPresencePerson[];
}

export interface PlatformCanvasSummary {
	readonly id: string;
	readonly workspace: string;
	readonly name: string;
	readonly revision: number;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface PlatformCanvasDetail {
	readonly canvas: PlatformCanvasSummary;
	readonly revision: number;
	readonly state: unknown;
}

export async function platformDocuments(workspace?: string): Promise<PlatformDocumentSummary[]> {
	const suffix = workspace === undefined || workspace === "" ? "" : `?workspace=${encodeURIComponent(workspace)}`;
	return await expectOk(await platformRequest<PlatformDocumentSummary[]>("GET", `/api/documents${suffix}`));
}

export async function platformCreateDocument(input: {
	readonly workspace: string;
	readonly name: string;
	readonly text?: string;
}): Promise<{ readonly document: PlatformDocumentSummary; readonly revision: number; readonly text: string }> {
	return await expectOk(await platformRequest("POST", "/api/documents", input));
}

export async function platformGetDocument(id: string): Promise<PlatformDocumentDetail> {
	return await expectOk(await platformRequest<PlatformDocumentDetail>("GET", `/api/documents/${encodeURIComponent(id)}`));
}

export async function platformUpdateDocument(
	id: string,
	input: {
		readonly name?: string;
		readonly text?: string;
		readonly edits?: readonly { readonly old: string; readonly new: string }[];
		readonly baseRevision?: number;
	},
): Promise<{ readonly document: PlatformDocumentSummary; readonly revision: number; readonly text: string }> {
	return await expectOk(await platformRequest("PUT", `/api/documents/${encodeURIComponent(id)}`, input));
}

export async function platformDeleteDocument(id: string): Promise<{ readonly deleted: boolean }> {
	return await expectOk(await platformRequest("DELETE", `/api/documents/${encodeURIComponent(id)}`));
}

export async function platformAddDocumentComment(
	id: string,
	input: { readonly body: string; readonly author?: string; readonly anchor?: string },
): Promise<{ readonly comment: PlatformDocumentComment }> {
	return await expectOk(await platformRequest("POST", `/api/documents/${encodeURIComponent(id)}/comments`, input));
}

export async function platformUpdateDocumentComment(
	id: string,
	commentId: string,
	input: { readonly body?: string; readonly resolved?: boolean },
): Promise<{ readonly updated: boolean }> {
	return await expectOk(
		await platformRequest("PATCH", `/api/documents/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, input),
	);
}

export async function platformDeleteDocumentComment(id: string, commentId: string): Promise<{ readonly deleted: boolean }> {
	return await expectOk(
		await platformRequest("DELETE", `/api/documents/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`),
	);
}

export async function platformDocumentPresence(id: string): Promise<PlatformPresence> {
	return await expectOk(await platformRequest<PlatformPresence>("GET", `/api/documents/${encodeURIComponent(id)}/presence`));
}

export async function platformTouchDocumentPresence(
	id: string,
	input: { readonly client: string; readonly name?: string; readonly cursor?: unknown; readonly selection?: unknown },
): Promise<PlatformPresence> {
	return await expectOk(await platformRequest<PlatformPresence>("POST", `/api/documents/${encodeURIComponent(id)}/presence`, input));
}

export async function platformLeaveDocumentPresence(id: string, client: string): Promise<PlatformPresence> {
	return await expectOk(
		await platformRequest<PlatformPresence>(
			"DELETE",
			`/api/documents/${encodeURIComponent(id)}/presence/${encodeURIComponent(client)}`,
		),
	);
}

export async function platformCanvases(workspace?: string): Promise<PlatformCanvasSummary[]> {
	const suffix = workspace === undefined || workspace === "" ? "" : `?workspace=${encodeURIComponent(workspace)}`;
	return await expectOk(await platformRequest<PlatformCanvasSummary[]>("GET", `/api/canvases${suffix}`));
}

export async function platformCreateCanvas(input: {
	readonly workspace: string;
	readonly name: string;
	readonly state?: unknown;
}): Promise<{ readonly canvas: PlatformCanvasSummary; readonly revision: number; readonly state: unknown }> {
	return await expectOk(await platformRequest("POST", "/api/canvases", input));
}

export async function platformGetCanvas(id: string): Promise<PlatformCanvasDetail> {
	return await expectOk(await platformRequest<PlatformCanvasDetail>("GET", `/api/canvases/${encodeURIComponent(id)}`));
}

export interface PlatformCanvasElementOps {
	readonly upsert?: readonly unknown[];
	readonly remove?: readonly string[];
}

export async function platformUpdateCanvas(
	id: string,
	input: {
		readonly name?: string;
		readonly state?: unknown;
		readonly ops?: readonly unknown[];
		readonly elementOps?: PlatformCanvasElementOps;
		readonly baseRevision?: number;
	},
): Promise<{ readonly canvas: PlatformCanvasSummary; readonly revision: number; readonly state: unknown }> {
	return await expectOk(await platformRequest("PUT", `/api/canvases/${encodeURIComponent(id)}`, input));
}

export async function platformDeleteCanvas(id: string): Promise<{ readonly deleted: boolean }> {
	return await expectOk(await platformRequest("DELETE", `/api/canvases/${encodeURIComponent(id)}`));
}

export async function platformCanvasPresence(id: string): Promise<PlatformPresence> {
	return await expectOk(await platformRequest<PlatformPresence>("GET", `/api/canvases/${encodeURIComponent(id)}/presence`));
}

export async function platformTouchCanvasPresence(
	id: string,
	input: { readonly client: string; readonly name?: string; readonly cursor?: unknown; readonly selection?: unknown },
): Promise<PlatformPresence> {
	return await expectOk(await platformRequest<PlatformPresence>("POST", `/api/canvases/${encodeURIComponent(id)}/presence`, input));
}

export async function platformLeaveCanvasPresence(id: string, client: string): Promise<PlatformPresence> {
	return await expectOk(
		await platformRequest<PlatformPresence>(
			"DELETE",
			`/api/canvases/${encodeURIComponent(id)}/presence/${encodeURIComponent(client)}`,
		),
	);
}

export type PlatformReachId = "local" | "tailscale" | "cloudflare";

export interface PlatformReachStatus {
	readonly id: PlatformReachId;
	readonly title: string;
	readonly available: boolean;
	readonly active: boolean;
	readonly baseUrl?: string;
	readonly joinUrl?: string;
	readonly allowedHosts: readonly string[];
	readonly detail?: string;
	readonly hint?: string;
}

interface PlatformReachResponse {
	readonly ok?: boolean;
	readonly error?: string;
	readonly reach?: readonly PlatformReachStatus[] | PlatformReachStatus;
}

export async function platformReachStatus(): Promise<readonly PlatformReachStatus[]> {
	const body = await expectOk(await platformRequest<PlatformReachResponse>("GET", "/api/control/reach"));
	if (body.ok === false) throw new Error(body.error ?? "reach is disabled");
	const reach = body.reach;
	if (reach === undefined) return [];
	if (Array.isArray(reach)) return reach as readonly PlatformReachStatus[];
	return [reach as PlatformReachStatus];
}

export async function platformReachOn(input: {
	readonly provider: "tailscale" | "cloudflare";
	readonly mode?: "serve" | "funnel";
	readonly token?: string;
	readonly hostname?: string;
	readonly quick?: boolean;
}): Promise<PlatformReachStatus> {
	const body = await expectOk(await platformRequest<PlatformReachResponse>("POST", "/api/control/reach/on", input));
	if (body.ok === false || body.reach === undefined) throw new Error(body.error ?? "reach provider failed to start");
	return body.reach as PlatformReachStatus;
}

export async function platformReachOff(provider: "tailscale" | "cloudflare"): Promise<PlatformReachStatus> {
	const body = await expectOk(await platformRequest<PlatformReachResponse>("POST", "/api/control/reach/off", { provider }));
	if (body.ok === false || body.reach === undefined) throw new Error(body.error ?? "reach provider failed to stop");
	return body.reach as PlatformReachStatus;
}

export interface PlatformExtensionComponents {
	readonly facets?: readonly string[];
	readonly skills?: number;
	readonly commands?: number;
	readonly agents?: number;
	readonly hooks?: number;
	readonly mcpServers?: number;
}

export interface PlatformExtensionSource {
	readonly kind: string;
	readonly git?: string;
	readonly ref?: string;
	readonly npm?: string;
	readonly version?: string;
	readonly path?: string;
	readonly folder?: string;
	readonly marketplace?: string;
	readonly name?: string;
}

export interface PlatformExtension {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category: string;
	readonly tags: readonly string[];
	readonly kind: "builtin" | "community" | "claude";
	readonly source: PlatformExtensionSource;
	readonly installed: boolean;
	readonly enabled: boolean;
	readonly loaded: boolean;
	readonly required: boolean;
	readonly builtIn: boolean;
	readonly folder?: string;
	readonly components: PlatformExtensionComponents;
	readonly updateAvailable?: boolean;
}

export interface PlatformExtensionMarketplaceSource {
	readonly id: string;
	readonly name: string;
	readonly url: string;
	readonly addedAt: string;
}

export interface PlatformExtensionMarketplaceEntry {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly version?: string;
	readonly author?: string;
	readonly category?: string;
	readonly tags: readonly string[];
	readonly marketplaceId: string;
	readonly marketplaceName: string;
	readonly source: PlatformExtensionSource | string;
	readonly installed: boolean;
	readonly installedVersion?: string;
	readonly enabled?: boolean;
}

export interface PlatformExtensionListResponse {
	readonly ok: boolean;
	readonly error?: string;
	readonly extensions: readonly PlatformExtension[];
	readonly marketplaces: readonly PlatformExtensionMarketplaceSource[];
}

export interface PlatformExtensionMarketplaceResponse {
	readonly ok: boolean;
	readonly error?: string;
	readonly entries: readonly PlatformExtensionMarketplaceEntry[];
	readonly sources: readonly PlatformExtensionMarketplaceSource[];
	readonly errors: readonly { readonly marketplaceId: string; readonly error: string }[];
}

function ensureExtensionOk<T extends { readonly ok?: boolean; readonly error?: string }>(body: T): T {
	if (body.ok === false) throw new Error(body.error ?? "extension request failed");
	return body;
}

export async function platformExtensions(): Promise<PlatformExtensionListResponse> {
	return ensureExtensionOk(
		await expectOk(await platformRequest<PlatformExtensionListResponse>("GET", "/api/extensions")),
	);
}

export async function platformExtensionMarketplace(): Promise<PlatformExtensionMarketplaceResponse> {
	return ensureExtensionOk(
		await expectOk(await platformRequest<PlatformExtensionMarketplaceResponse>("GET", "/api/extensions/marketplace")),
	);
}

export async function platformAddExtensionMarketplace(input: {
	readonly url: string;
	readonly name?: string;
}): Promise<{ readonly source: PlatformExtensionMarketplaceSource; readonly sources: readonly PlatformExtensionMarketplaceSource[] }> {
	const body = ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly source: PlatformExtensionMarketplaceSource;
				readonly sources: readonly PlatformExtensionMarketplaceSource[];
			}>("POST", "/api/extensions/marketplace", input),
		),
	);
	return { source: body.source, sources: body.sources };
}

export async function platformRemoveExtensionMarketplace(id: string): Promise<readonly PlatformExtensionMarketplaceSource[]> {
	const body = ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly sources: readonly PlatformExtensionMarketplaceSource[];
			}>("DELETE", `/api/extensions/marketplace/${encodeURIComponent(id)}`),
		),
	);
	return body.sources;
}

export async function platformInstallExtension(input: {
	readonly source?: Record<string, unknown>;
	readonly marketplaceId?: string;
	readonly name?: string;
}): Promise<{ readonly extension?: PlatformExtension; readonly extensions?: readonly PlatformExtension[] }> {
	return ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly extension?: PlatformExtension;
				readonly extensions?: readonly PlatformExtension[];
			}>("POST", "/api/extensions/install", input),
		),
	);
}

export async function platformToggleExtension(name: string, enabled: boolean): Promise<readonly PlatformExtension[]> {
	const body = ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly extensions: readonly PlatformExtension[];
			}>("POST", "/api/extensions/toggle", { name, enabled }),
		),
	);
	return body.extensions;
}

export async function platformRemoveExtension(name: string): Promise<readonly PlatformExtension[]> {
	const body = ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly extensions: readonly PlatformExtension[];
			}>("POST", "/api/extensions/remove", { name }),
		),
	);
	return body.extensions;
}

export async function platformUpdateExtension(name: string): Promise<readonly PlatformExtension[]> {
	const body = ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly extensions: readonly PlatformExtension[];
			}>("POST", "/api/extensions/update", { name }),
		),
	);
	return body.extensions;
}

export async function platformRollbackExtension(name: string): Promise<readonly PlatformExtension[]> {
	const body = ensureExtensionOk(
		await expectOk(
			await platformRequest<{
				readonly ok: boolean;
				readonly error?: string;
				readonly extensions: readonly PlatformExtension[];
			}>("POST", "/api/extensions/rollback", { name }),
		),
	);
	return body.extensions;
}
