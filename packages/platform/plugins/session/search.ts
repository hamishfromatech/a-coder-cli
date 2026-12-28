// Incremental SQLite FTS5 index over the JSONL session transcripts.

import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  openNodeSqliteDatabase,
  type SqliteDatabase,
  type SqliteExecutor,
} from "@earendil-works/a-coder-platform/v1/server";
import { messageTextOf } from "./transcript-text.ts";

export interface TranscriptSearchHit {
	readonly sessionId: string;
	readonly line: number;
	readonly role: string;
	readonly timestamp?: string;
	readonly text: string;
	readonly snippet: string;
}

export interface TranscriptSearchOptions {
	/** Restrict hits to one session id. */
	readonly session?: string;
	/** Restrict hits to these session ids. Empty set matches nothing. */
	readonly sessions?: ReadonlySet<string>;
	readonly limit?: number;
}

export interface TranscriptSearchPage {
	readonly hits: TranscriptSearchHit[];
	readonly more: boolean;
}

interface IndexedFileRow {
	readonly session_id: string;
	readonly mtime_ms: number;
	readonly size: number;
}

interface SearchableRow {
	readonly line: number;
	readonly role: string;
	readonly timestamp: string;
	readonly text: string;
}

interface HitRow {
	readonly session_id: string;
	readonly line: number;
	readonly role: string;
	readonly timestamp: string;
	readonly text: string;
	readonly snippet: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS indexed_files (
	session_id TEXT PRIMARY KEY,
	mtime_ms REAL NOT NULL,
	size INTEGER NOT NULL,
	messages INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS transcript_fts USING fts5(
	session_id UNINDEXED,
	line UNINDEXED,
	role UNINDEXED,
	timestamp UNINDEXED,
	text,
	tokenize = 'porter unicode61'
);
`;

/** FTS5 query text: each whitespace term is quoted (operators neutralized), the last one prefix-matched. */
function matchQuery(raw: string): string | undefined {
	const terms = raw
		.trim()
		.split(/\s+/)
		.filter((term) => term.length > 0)
		.slice(0, 16);
	if (terms.length === 0) return undefined;
	return terms
		.map((term, index) => {
			const escaped = term.replace(/"/g, '""');
			return index === terms.length - 1 ? `"${escaped}"*` : `"${escaped}"`;
		})
		.join(" ");
}

function searchableRows(text: string): SearchableRow[] {
	const rows: SearchableRow[] = [];
	const lines = text.split("\n");
	for (let index = 0; index < lines.length; index += 1) {
		const raw = lines[index]!.trim();
		if (raw === "") continue;
		let entry: unknown;
		try {
			entry = JSON.parse(raw);
		} catch {
			continue;
		}
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const record = entry as Record<string, unknown>;
		if (record.type !== "message") continue;
		const message = record.message;
		if (message === null || typeof message !== "object" || Array.isArray(message)) continue;
		const role = (message as { readonly role?: unknown }).role;
		if (role !== "user" && role !== "assistant") continue;
		const body = messageTextOf(message).trim();
		if (body === "") continue;
		const messageTimestamp = (message as { readonly timestamp?: unknown }).timestamp;
		const timestamp =
			typeof record.timestamp === "string"
				? record.timestamp
				: typeof messageTimestamp === "number"
					? new Date(messageTimestamp).toISOString()
					: "";
		rows.push({ line: index + 1, role, timestamp, text: body });
	}
	return rows;
}

async function transaction(db: SqliteDatabase, run: (tx: SqliteExecutor) => Promise<void>): Promise<void> {
	await db.transaction(async (tx) => {
		await run(tx);
	});
}

/** Brings the FTS table in line with the JSONL transcripts, reindexing only files whose mtime or size changed. */
async function syncIndex(db: SqliteDatabase, dataDir: string): Promise<void> {
	const sessionsDir = join(dataDir, "sessions");
	let names: string[];
	try {
		names = (await readdir(sessionsDir)).filter((name) => name.endsWith(".jsonl"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	const known = new Map<string, IndexedFileRow>();
	for (const row of await db.all<IndexedFileRow>("SELECT session_id, mtime_ms, size FROM indexed_files")) {
		known.set(row.session_id, row);
	}
	const present = new Set<string>();
	for (const name of names) {
		const sessionId = name.slice(0, -".jsonl".length);
		present.add(sessionId);
		const file = join(sessionsDir, name);
		let info: Awaited<ReturnType<typeof stat>>;
		try {
			info = await stat(file);
		} catch {
			continue;
		}
		const prior = known.get(sessionId);
		if (prior !== undefined && prior.mtime_ms === info.mtimeMs && prior.size === info.size) continue;
		let text: string;
		try {
			text = await readFile(file, "utf8");
		} catch {
			continue;
		}
		const rows = searchableRows(text);
		await transaction(db, async (tx) => {
			await tx.run("DELETE FROM transcript_fts WHERE session_id = ?", sessionId);
			for (const row of rows) {
				await tx.run(
					"INSERT INTO transcript_fts (session_id, line, role, timestamp, text) VALUES (?, ?, ?, ?, ?)",
					sessionId,
					row.line,
					row.role,
					row.timestamp,
					row.text,
				);
			}
			await tx.run(
				`INSERT INTO indexed_files (session_id, mtime_ms, size, messages) VALUES (?, ?, ?, ?)
					ON CONFLICT(session_id) DO UPDATE SET mtime_ms = excluded.mtime_ms, size = excluded.size, messages = excluded.messages`,
				sessionId,
				info.mtimeMs,
				info.size,
				rows.length,
			);
		});
	}
	for (const sessionId of known.keys()) {
		if (present.has(sessionId)) continue;
		await transaction(db, async (tx) => {
			await tx.run("DELETE FROM transcript_fts WHERE session_id = ?", sessionId);
			await tx.run("DELETE FROM indexed_files WHERE session_id = ?", sessionId);
		});
	}
}

/**
 * Searches user and assistant transcript messages across the server's sessions.
 * Opens the index for the duration of the call so no connection outlives the server process.
 */
export async function searchTranscripts(
	dataDir: string,
	query: string,
	options: TranscriptSearchOptions = {},
): Promise<TranscriptSearchPage> {
	const match = matchQuery(query);
	if (match === undefined) return { hits: [], more: false };
	if (options.sessions !== undefined && options.sessions.size === 0) return { hits: [], more: false };
	const limit = options.limit ?? 30;
	const dbPath = join(dataDir, "search.sqlite");
	await mkdir(dirname(dbPath), { recursive: true });
	const db = await openNodeSqliteDatabase(dbPath, { busyTimeoutMs: 5000 });
	try {
		await db.exec(SCHEMA);
		await syncIndex(db, dataDir);
		const clauses: string[] = ["transcript_fts MATCH ?"];
		const params: Array<string | number> = [match];
		if (options.session !== undefined) {
			clauses.push("session_id = ?");
			params.push(options.session);
		}
		if (options.sessions !== undefined) {
			const ids = [...options.sessions];
			clauses.push(`session_id IN (${ids.map(() => "?").join(", ")})`);
			params.push(...ids);
		}
		let rows: HitRow[];
		try {
			rows = await db.all<HitRow>(
				`SELECT session_id, line, role, timestamp, text, snippet(transcript_fts, 4, '', '', '…', 24) AS snippet
					FROM transcript_fts WHERE ${clauses.join(" AND ")} ORDER BY rank LIMIT ?`,
				...params,
				limit + 1,
			);
		} catch {
			// Sanitized queries should always parse; never fail a request on FTS syntax.
			return { hits: [], more: false };
		}
		const more = rows.length > limit;
		const hits = rows.slice(0, limit).map((row) => ({
			sessionId: row.session_id,
			line: row.line,
			role: row.role,
			text: row.text,
			snippet: row.snippet,
			...(row.timestamp === "" ? {} : { timestamp: row.timestamp }),
		}));
		return { hits, more };
	} finally {
		await db.close();
	}
}
