// Connection mode for a local A-Coder platform server.
//
// The Tauri layer resolves `<dataDir>/server.json` + the owner token (or
// `ACODER_SERVER_URL` for the URL) and proxies authenticated JSON calls, so the
// webview never needs loopback CORS access or the token itself.

import { invoke } from "@tauri-apps/api/core";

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
	readonly workspaceId?: string;
	readonly workspaceName?: string;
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
}

export async function platformInfo(): Promise<PlatformInfo> {
	return await invoke<PlatformInfo>("platform_info");
}

/** Raw authenticated request to the loopback platform server (proxied by Rust). */
export async function platformRequest<T = unknown>(
	method: string,
	path: string,
	body?: unknown,
): Promise<PlatformResponse<T>> {
	return await invoke<PlatformResponse<T>>("platform_request", {
		args: {
			method,
			path,
			...(body === undefined ? {} : { body }),
		},
	});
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

export async function platformWorkspaces(): Promise<PlatformWorkspace[]> {
	return await expectOk(await platformRequest<PlatformWorkspace[]>("GET", "/api/things/workspaces"));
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

export async function platformTurn(sessionId: string, prompt: string): Promise<PlatformTurnResult> {
	return await expectOk(
		await platformRequest<PlatformTurnResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/turn`,
			{ prompt },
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

export interface PlatformSessionInfo {
	readonly model: string;
	readonly cwd: string;
	readonly entries: number;
	readonly input: number;
	readonly output: number;
	readonly totalTokens: number;
	readonly cost: number;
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

export async function platformEntries(sessionId: string, max?: number): Promise<PlatformSessionEntry[]> {
	const query = max === undefined ? "" : `?max=${encodeURIComponent(String(max))}`;
	return await expectOk(
		await platformRequest<PlatformSessionEntry[]>("GET", `/api/sessions/${encodeURIComponent(sessionId)}/entries${query}`),
	);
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
): Promise<PlatformDeliverResult> {
	return await expectOk(
		await platformRequest<PlatformDeliverResult>(
			"POST",
			`/api/sessions/${encodeURIComponent(sessionId)}/deliver`,
			{ prompt, mode },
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
