import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "./database.ts";

type SqliteStatement = {
	run(...params: SqliteValue[]): { changes: number | bigint };
	get(...params: SqliteValue[]): unknown;
	all(...params: SqliteValue[]): unknown[];
};

type SqliteConnection = {
	exec(sql: string): void;
	prepare(sql: string): SqliteStatement;
	close(): void;
};

type NodeSqliteModule = {
	DatabaseSync: new (path: string, options?: { timeout?: number; readOnly?: boolean }) => SqliteConnection;
};

type BunSqliteModule = {
	Database: new (path: string, options?: { readonly?: boolean }) => SqliteConnection;
};

type SqliteLoader = {
	open(path: string, options: { timeout: number; readOnly?: boolean }): SqliteConnection;
};

function loadSqlite(): SqliteLoader {
	const nodeSqlite = process.getBuiltinModule("node:sqlite") as NodeSqliteModule | undefined;
	if (typeof nodeSqlite?.DatabaseSync === "function") {
		return { open: (path, options) => new nodeSqlite.DatabaseSync(path, options) };
	}
	const bunSqlite = process.getBuiltinModule("bun:sqlite") as BunSqliteModule | undefined;
	if (typeof bunSqlite?.Database === "function") {
		return {
			open: (path, options) => {
				const database = new bunSqlite.Database(path, options.readOnly ? { readonly: true } : undefined);
				database.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.timeout))}`);
				return database;
			},
		};
	}
	throw new Error("SQLite is unavailable in this runtime (neither node:sqlite nor bun:sqlite is available)");
}

/** Node SQLite connection settings for a database file. */
export type NodeSqliteDatabaseOptions = {
	/**
	 * `read-only` opens an existing file for reads (another process may write it): no directory is made, nothing is
	 * configured or checkpointed, and transactions are deferred (`BEGIN`), reading one snapshot. `read-write` by default.
	 */
	readonly mode?: NodeSqliteMode;
	/** SQLite WAL auto-checkpoint threshold. SQLite and this adapter default to 1,000 pages; 0 disables it. */
	readonly walAutoCheckpointPages?: number;
	/** Time SQLite waits for a competing file lock. SQLite defaults to 0; this adapter defaults to 5,000 ms. */
	readonly busyTimeoutMs?: number;
};

/** How a connection opens its file. */
export type NodeSqliteMode = "read-write" | "read-only";

const DEFAULT_WAL_AUTO_CHECKPOINT_PAGES = 1_000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

type TransactionScope = { active: boolean };

const ignore = (): void => {};

/**
 * Runs operations in call order. An operation starts immediately when nothing is running or waiting;
 * otherwise it waits for everything before it. An asynchronous operation holds the queue until it settles.
 */
class SerialOperationQueue {
	private tail: Promise<void> = Promise.resolve();
	private pending = 0;

	run<T>(operation: () => T): Promise<T> {
		if (this.pending > 0) return this.enqueue(operation);
		try {
			return Promise.resolve(operation());
		} catch (error) {
			return Promise.reject(error);
		}
	}

	runAsync<T>(operation: () => Promise<T>): Promise<T> {
		if (this.pending > 0) return this.enqueue(operation);
		this.pending++;
		// Publish the barrier before the operation starts, so calls it makes synchronously wait behind it.
		const { promise: barrier, resolve: releaseBarrier } = Promise.withResolvers<void>();
		this.tail = barrier;
		let started: Promise<T>;
		try {
			started = operation();
		} catch (error) {
			started = Promise.reject(error);
		}
		return started.finally(() => {
			this.pending--;
			releaseBarrier();
		});
	}

	private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
		this.pending++;
		return this.release(this.tail.then(operation));
	}

	private release<T>(operation: Promise<T>): Promise<T> {
		const settled = operation.finally(() => {
			this.pending--;
		});
		this.tail = settled.then(ignore, ignore);
		return settled;
	}
}

/** How many prepared statements one connection keeps. */
const STATEMENT_CACHE_LIMIT = 256;

/**
 * Executes SQL on one connection. Prepared statements are cached per connection by SQL text, so the
 * database and its transaction handles share them across transactions. The cache keeps the
 * `STATEMENT_CACHE_LIMIT` most recently used statements, so callers generating SQL of unbounded shapes
 * cannot grow it without bound.
 */
abstract class NodeSqliteExecutor implements SqliteExecutor {
	protected readonly database: SqliteConnection;
	protected readonly statements: Map<string, SqliteStatement>;

	constructor(database: SqliteConnection, statements: Map<string, SqliteStatement>) {
		this.database = database;
		this.statements = statements;
	}

	exec(sql: string): Promise<void> {
		return this.runOperation(() => {
			this.database.exec(sql);
		});
	}

	run(sql: string, ...params: SqliteValue[]): Promise<void> {
		return this.runOperation(() => {
			this.statement(sql).run(...params);
		});
	}

	runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
		return this.runOperation(() => Number(this.statement(sql).run(...params).changes));
	}

	get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
		return this.runOperation(() => {
			// node:sqlite returns undefined for no row; bun:sqlite returns null.
			const row = this.statement(sql).get(...params) as T | null | undefined;
			return row ?? undefined;
		});
	}

	all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
		return this.runOperation(() => this.statement(sql).all(...params) as T[]);
	}

	protected abstract runOperation<T>(operation: () => T): Promise<T>;

	private statement(sql: string): SqliteStatement {
		const statements = this.statements;
		let statement = statements.get(sql);
		if (statement !== undefined) {
			// Recency matters only once evictions come near: a small cache keeps one lookup per statement.
			if (statements.size > STATEMENT_CACHE_LIMIT / 2) {
				statements.delete(sql);
				statements.set(sql, statement);
			}
			return statement;
		}
		statement = this.database.prepare(sql);
		statements.set(sql, statement);
		// A Map iterates in insertion order: its first key is the least recently used statement.
		if (statements.size > STATEMENT_CACHE_LIMIT) statements.delete(statements.keys().next().value!);
		return statement;
	}
}

class NodeSqliteTransaction extends NodeSqliteExecutor {
	private readonly scope: TransactionScope;

	constructor(database: SqliteConnection, statements: Map<string, SqliteStatement>, scope: TransactionScope) {
		super(database, statements);
		this.scope = scope;
	}

	protected async runOperation<T>(operation: () => T): Promise<T> {
		if (!this.scope.active) throw new Error("SQLite transaction handle is no longer active");
		return operation();
	}
}

/** `SqliteDatabase` adapter backed by Node's built-in `node:sqlite`. */
export class NodeSqliteDatabase extends NodeSqliteExecutor implements SqliteDatabase {
	private readonly access = new SerialOperationQueue();
	private readonly mode: NodeSqliteMode;
	private closed = false;

	constructor(database: SqliteConnection, mode: NodeSqliteMode = "read-write") {
		super(database, new Map());
		this.mode = mode;
	}

	transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
		return this.access.runAsync(async () => {
			// A writer takes the write lock at once; a read-only connection cannot, and reads one snapshot.
			this.database.exec(this.mode === "read-only" ? "BEGIN" : "BEGIN IMMEDIATE");
			const scope = { active: true };
			try {
				const result = await callback(new NodeSqliteTransaction(this.database, this.statements, scope));
				scope.active = false;
				this.database.exec("COMMIT");
				return result;
			} catch (error) {
				scope.active = false;
				try {
					this.database.exec("ROLLBACK");
				} catch (rollbackError) {
					throw new AggregateError([error, rollbackError], "SQLite transaction failed and rollback failed");
				}
				throw error;
			}
		});
	}

	close(): Promise<void> {
		return this.access.run(() => {
			if (this.closed) return;
			this.closed = true;
			this.statements.clear();
			try {
				if (this.mode === "read-write") this.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
			} finally {
				this.database.close();
			}
		});
	}

	protected runOperation<T>(operation: () => T): Promise<T> {
		return this.access.run(operation);
	}
}

/** Open and configure a Node-backed SQLite database facade. */
export async function openNodeSqliteDatabase(
	path: string,
	options: NodeSqliteDatabaseOptions = {},
): Promise<NodeSqliteDatabase> {
	const sqlite = loadSqlite();
	const checkpointPages = options.walAutoCheckpointPages ?? DEFAULT_WAL_AUTO_CHECKPOINT_PAGES;
	const timeout = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
	if (options.mode === "read-only")
		return new NodeSqliteDatabase(sqlite.open(path, { timeout, readOnly: true }), "read-only");
	if (path !== ":memory:") await mkdir(dirname(path), { recursive: true });
	const database = sqlite.open(path, { timeout });
	const adapter = new NodeSqliteDatabase(database);
	try {
		await adapter.exec("PRAGMA journal_mode = WAL");
		await adapter.exec("PRAGMA synchronous = NORMAL");
		await adapter.exec(`PRAGMA wal_autocheckpoint = ${checkpointPages}`);
		return adapter;
	} catch (error) {
		try {
			await adapter.close();
		} catch {
			// Preserve the configuration failure.
		}
		throw error;
	}
}
