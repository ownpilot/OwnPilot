/**
 * PostgreSQL Database Adapter
 *
 * Uses the 'pg' package with connection pooling
 */

import type { DatabaseAdapter, DatabaseConfig, Row, QueryParams } from './types.js';
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getLog } from '../../services/log.js';
import {
  DB_POOL_MAX,
  DB_IDLE_TIMEOUT_MS,
  DB_CONNECT_TIMEOUT_MS,
  DB_STATEMENT_TIMEOUT_MS,
  DB_IDLE_TX_TIMEOUT_MS,
  DB_KEEPALIVE,
} from '../../config/defaults.js';

/**
 * Per-transaction context threaded through repository calls.
 *
 * `state` exists because the AsyncLocalStorage store outlives the transaction:
 * async work spawned inside fn (EventBus listeners, fire-and-forget promises)
 * and fn's own continuation after a timeout keep seeing this store after the
 * client was committed/rolled back and released to the pool (rounds 42/F420,
 * F421). Only an `active` context may use `client`.
 */
interface TxContext {
  client: pg.PoolClient;
  state: 'active' | 'committed' | 'failed';
}

/**
 * AsyncLocalStorage to thread the transaction client through repository calls.
 * When inside a transaction, query/queryOne/execute use this client instead of the pool.
 */
const txClientStorage = new AsyncLocalStorage<TxContext>();

// Fix pg timezone handling: TIMESTAMP WITHOUT TIME ZONE (OID 1114) values are stored
// as UTC in this codebase, but pg's default parser interprets them as local time.
// This causes shifted dates on non-UTC machines (e.g. UTC+3 → 3-hour shift).
// Force UTC interpretation by appending 'Z' before parsing.
pg.types.setTypeParser(1114, (str: string) => new Date(str + 'Z'));

const log = getLog('PostgresAdapter');

/**
 * F670: Postgres cannot store U+0000 in any text value — a string parameter
 * containing it fails the WHOLE statement (22021) whatever the column type
 * (text, varchar, jsonb, even bytea text input). Such a value can never be
 * written or matched, so replacing the NUL with U+FFFD only changes statements
 * that would otherwise fail, and leaves a visible marker instead of silently
 * dropping the character. Only strings (and string elements of array params)
 * are touched; Buffers are sent in binary format and are never modified.
 */
function replaceNulChars(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.includes('\u0000') ? value.replaceAll('\u0000', '�') : value;
  }
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const next = replaceNulChars(value[i]);
      if (next !== value[i]) (out ??= value.slice())[i] = next;
    }
    return out ?? value;
  }
  return value;
}

/**
 * JSON escapes JSONB can never store, each preceded by an even run of
 * backslashes (i.e. a real escape): `\u0000` (22P05) and an unpaired UTF-16
 * surrogate (22P02, F720 — e.g. an emoji cut in half by `.slice()`, which
 * JSON.stringify emits as `\ud83d`). A valid surrogate pair is matched as one
 * token first so it is kept.
 */
const JSON_UNSTORABLE_ESCAPE =
  /(?<!\\)((?:\\\\)*)(\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u0000|\\u[dD][89a-fA-F][0-9a-fA-F]{2})/g;
const MAYBE_UNSTORABLE_ESCAPE = /\\u(?:0000|[dD][89a-fA-F])/;

/** SQLSTATEs Postgres raises for JSON_UNSTORABLE_ESCAPE in a JSONB value. */
function isJsonEscapeRejection(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === '22P05' || code === '22P02';
}

let paramProbeSeq = 0;

/** Parameter types (as reported by pg_prepared_statements) that hold a JSON document. */
const JSON_PARAM_TYPE = /^jsonb?(\[\])?$/;

/**
 * F671/F720: repositories JSON.stringify() values for JSONB columns, which
 * turns a NUL into `\u0000` (22P05) and a lone surrogate into e.g. `\ud83d`
 * (22P02). The adapter cannot tell a JSONB parameter from a TEXT one (where
 * such text is legitimate), so in autocommit the result is ONLY sent after
 * Postgres already rejected the statement (in a transaction only for params
 * Postgres types as json/jsonb, see runCandidateInTx), and only parameters that
 * are complete JSON documents (or plain objects pg would JSON-encode) are
 * rewritten (escape -> the U+FFFD escape). `onlyIndex` restricts the rewrite to
 * the given parameter positions.
 * Returns null when nothing would change, so an unrelated error is rethrown.
 */
function replaceInvalidJsonEscapes(
  params: QueryParams,
  onlyIndex?: (index: number) => boolean
): QueryParams | null {
  let changed = false;
  const fix = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (!MAYBE_UNSTORABLE_ESCAPE.test(value)) return value;
      const fixed = value.replace(JSON_UNSTORABLE_ESCAPE, (m, bs: string, esc: string) =>
        esc.length === 12 ? m : `${bs}\\ufffd`
      );
      if (fixed === value) return value;
      try {
        JSON.parse(value);
      } catch {
        return value; // not a JSON document — plain text, leave it alone
      }
      changed = true;
      return fixed;
    }
    if (Array.isArray(value)) return value.map(fix);
    if (
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      !ArrayBuffer.isView(value) &&
      typeof (value as { toPostgres?: unknown }).toPostgres !== 'function'
    ) {
      return fix(JSON.stringify(value)); // exactly what pg would send
    }
    return value;
  };
  const out = params.map((value, i) => (onlyIndex && !onlyIndex(i) ? value : fix(value)));
  return changed ? out : null;
}

const { Pool } = pg;
type PoolType = InstanceType<typeof Pool>;

export class PostgresAdapter implements DatabaseAdapter {
  readonly type = 'postgres' as const;
  private pool: PoolType | null = null;
  private config: DatabaseConfig;

  constructor(config: DatabaseConfig) {
    this.config = config;
  }

  /**
   * Initialize the database connection pool
   */
  async initialize(): Promise<void> {
    // H-D10 fix: install per-connection statement_timeout and
    // idle_in_transaction_session_timeout. These are applied via the libpq
    // `options` startup parameter (`-c name=value`) rather than a post-connect
    // `SET` query. The SET approach raced the consumer's first query: pg-pool
    // does NOT await `connect` listeners, so it handed the fresh client to a
    // caller whose first query ran *concurrently* with the not-yet-finished
    // SET — that both triggered pg's "client is already executing a query"
    // deprecation warning AND let the first query on every new connection run
    // before statement_timeout was in effect. Startup options apply server-side
    // before any query, so there is no race and the first query is protected.
    // Values are milliseconds (Postgres GUC default unit), matching the prior
    // `SET statement_timeout = <ms>` semantics. 0 disables (option omitted).
    const startupOptions: string[] = [];
    if (DB_STATEMENT_TIMEOUT_MS > 0) {
      startupOptions.push(`-c statement_timeout=${DB_STATEMENT_TIMEOUT_MS}`);
    }
    if (DB_IDLE_TX_TIMEOUT_MS > 0) {
      startupOptions.push(`-c idle_in_transaction_session_timeout=${DB_IDLE_TX_TIMEOUT_MS}`);
    }

    this.pool = new Pool({
      connectionString: this.config.postgresUrl,
      max: this.config.postgresPoolSize || DB_POOL_MAX,
      idleTimeoutMillis: DB_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: DB_CONNECT_TIMEOUT_MS,
      // SO_KEEPALIVE so the OS probes idle sockets and the pool recycles a
      // dead connection (DB restart / host sleep) instead of handing it out
      // and failing the next query with "Connection terminated unexpectedly".
      keepAlive: DB_KEEPALIVE,
      ...(startupOptions.length > 0 ? { options: startupOptions.join(' ') } : {}),
    });

    // Handle idle client errors gracefully — without this listener,
    // a terminated connection (e.g. admin restart) becomes an uncaught exception
    // that crashes the process. The pool will automatically replace dead clients.
    this.pool.on('error', (err: Error) => {
      log.warn('[PostgreSQL] Idle client error (pool will reconnect):', err.message);
    });

    // Test connection and register pgvector types
    const client = await this.pool.connect();
    try {
      await client.query('SELECT 1');

      // Register pgvector type handlers (vector <-> number[])
      try {
        const pgvectorModule = await import('pgvector/pg');
        await pgvectorModule.registerTypes(client);
        log.info(
          `[PostgreSQL] Connected to ${this.config.postgresHost || 'database'} (pgvector enabled)`
        );
      } catch {
        log.info(
          `[PostgreSQL] Connected to ${this.config.postgresHost || 'database'} (pgvector not available)`
        );
      }
    } finally {
      client.release();
    }
  }

  isConnected(): boolean {
    return this.pool !== null;
  }

  /**
   * Classify an error as a transient connection failure (dead/stale socket)
   * rather than a query-level error. These are safe to retry once on a fresh
   * pool connection: the failing socket has already been removed from the pool
   * by pg's internal error handling, so the retry pulls a healthy connection.
   *
   * Covers Node socket errors (ECONNRESET/EPIPE/ETIMEDOUT), Postgres connection
   * exception SQLSTATEs (class 08 + 57P01 admin shutdown), and the pg-pool
   * "Connection terminated…" messages that have no machine-readable code.
   */
  private isTransientConnectionError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const code = (err as { code?: string }).code;
    if (
      code &&
      ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', '57P01', '08000', '08003', '08006'].includes(code)
    ) {
      return true;
    }
    const msg = err.message.toLowerCase();
    return (
      msg.includes('connection terminated') ||
      msg.includes('connection ended') ||
      msg.includes('server closed the connection') ||
      msg.includes('terminating connection')
    );
  }

  /**
   * Run a query through the transaction client (if inside one) or the pool.
   *
   * When NOT in a transaction, a transient connection error is retried exactly
   * once against the pool — the stale client is gone and a fresh connect
   * succeeds. Inside a transaction we never retry: the statement is bound to a
   * single BEGIN-scoped client, and silently re-running it on a new connection
   * would break atomicity (and run outside the now-aborted transaction).
   */
  private async runQuery(sql: string, params: QueryParams): Promise<pg.QueryResult> {
    const tx = txClientStorage.getStore();
    // F420: a statement issued from a transaction that already failed (rolled
    // back / timed out) must not run anywhere — on the old client it would be
    // pipelined after the ROLLBACK and autocommit; on the pool it would commit
    // a fragment of a transaction the caller was told failed.
    if (tx?.state === 'failed') {
      throw new Error('Transaction is no longer active (rolled back or timed out)');
    }
    // F421: after a COMMIT the client is back in the pool (possibly inside
    // another caller's transaction), so work spawned inside the committed
    // transaction runs on the pool like any non-transactional query.
    const txClient = tx?.state === 'active' ? tx.client : undefined;
    const target = txClient ?? this.pool!;
    const safeParams = replaceNulChars(params) as QueryParams;
    if (tx && txClient && replaceInvalidJsonEscapes(safeParams)) {
      return await this.runCandidateInTx(tx, sql, safeParams);
    }
    try {
      return await target.query(sql, safeParams);
    } catch (err) {
      // F671/F720: a rejected autocommit statement wrote nothing, so it is
      // safe to re-run with the unstorable JSON escapes neutralized. Inside a
      // transaction see runCandidateInTx.
      if (!txClient && isJsonEscapeRejection(err)) {
        const jsonSafeParams = replaceInvalidJsonEscapes(safeParams);
        if (jsonSafeParams) {
          log.warn(
            '[PostgreSQL] Unstorable JSON escape (NUL / lone surrogate) replaced with U+FFFD'
          );
          return await this.pool!.query(sql, jsonSafeParams);
        }
      }
      if (txClient || !this.isTransientConnectionError(err)) throw err;
      log.warn(
        '[PostgreSQL] Transient connection error — retrying once on a fresh connection:',
        (err as Error).message
      );
      return await this.pool!.query(sql, safeParams);
    }
  }

  /**
   * F721: inside a transaction a rejected statement aborts the whole
   * transaction, so the F671/F720 retry cannot run after the fact. When a
   * JSON-document param carries an escape JSONB can never store, ask Postgres
   * which type it infers for each parameter (PREPARE + pg_prepared_statements,
   * no data effect) and repair only json/jsonb-typed params up front: for
   * those the original value could never be stored, while a TEXT param keeps
   * its exact text. No savepoint/rollback is involved, so a concurrent
   * statement of the same transaction can never be undone by this path.
   */
  private async runCandidateInTx(
    tx: TxContext,
    sql: string,
    params: QueryParams
  ): Promise<pg.QueryResult> {
    const name = `ownpilot_param_probe_${++paramProbeSeq}`;
    let types: string[] = [];
    for (const step of ['prepare', 'describe', 'deallocate'] as const) {
      // F420/F421: the transaction may end while we wait — re-route then.
      if (tx.state !== 'active') return this.runQuery(sql, params);
      if (step === 'prepare') await tx.client.query(`PREPARE ${name} AS ${sql}`);
      else if (step === 'deallocate') await tx.client.query(`DEALLOCATE ${name}`);
      else {
        const { rows } = await tx.client.query<{ types: string[] | null }>(
          'SELECT parameter_types::text[] AS types FROM pg_prepared_statements WHERE name = $1',
          [name]
        );
        types = rows[0]?.types ?? [];
      }
    }
    const repaired = replaceInvalidJsonEscapes(params, (i) => JSON_PARAM_TYPE.test(types[i] ?? ''));
    if (repaired) {
      log.warn('[PostgreSQL] Unstorable JSON escape (NUL / lone surrogate) replaced with U+FFFD');
    }
    if (tx.state !== 'active') return this.runQuery(sql, params);
    return tx.client.query(sql, repaired ?? params);
  }

  async query<T extends object = Row>(sql: string, params: QueryParams = []): Promise<T[]> {
    if (!this.pool) throw new Error('Database not initialized');
    const convertedSql = this.convertPlaceholders(sql);
    const result = await this.runQuery(convertedSql, params);
    return result.rows as T[];
  }

  async queryOne<T extends object = Row>(sql: string, params: QueryParams = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async execute(
    sql: string,
    params: QueryParams = []
  ): Promise<{ changes: number; lastInsertRowid?: number | bigint }> {
    if (!this.pool) throw new Error('Database not initialized');
    const convertedSql = this.convertPlaceholders(sql);
    const result = await this.runQuery(convertedSql, params);
    return {
      changes: result.rowCount ?? 0,
    };
  }

  async transaction<T>(fn: () => Promise<T>, timeoutMs = 30000): Promise<T> {
    if (!this.pool) throw new Error('Database not initialized');
    const client = await this.pool.connect();

    // CRIT-1 fix: race fn against a timeout instead of letting a timer fire
    // concurrently with fn. The previous design released the client to the
    // pool on timeout while fn was still running — fn's later queries could
    // land on a different request's transaction or throw asynchronously.
    //
    // The race ensures that either fn finishes (commit/rollback as usual) or
    // the wrapper throws a TimeoutError (rollback in catch). The client is
    // released exactly once, in finally. On timeout we pass an Error to
    // release(): pg-pool DISCARDS the client (closes the underlying socket)
    // instead of returning it to the pool, so any in-flight fn() query
    // observes a destroyed connection and any subsequent fn() queries fail
    // loudly instead of corrupting another caller's state.
    const tx: TxContext = { client, state: 'active' };
    let timeoutHandle: NodeJS.Timeout | undefined;
    let timedOut = false;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        // Synchronously, before anything else runs: fn's next statement
        // (issued when its in-flight query returns) must be refused rather
        // than pipelined after our ROLLBACK, where it would autocommit.
        tx.state = 'failed';
        reject(new Error(`Transaction timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      await client.query('BEGIN');
      const result = await Promise.race([txClientStorage.run(tx, fn), timeoutPromise]);
      await client.query('COMMIT');
      tx.state = 'committed';
      return result;
    } catch (error) {
      tx.state = 'failed';
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        log.error('[PostgreSQL] Rollback failed:', rollbackError);
      }
      throw error;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      try {
        // On timeout, force the pool to destroy this client (the connection
        // may still be servicing fn's in-flight query). On the happy path,
        // call release() with no arg so the client returns to the pool.
        if (timedOut) {
          client.release(new Error('Transaction timed out — client discarded'));
        } else {
          client.release();
        }
      } catch (releaseError) {
        log.error('[PostgreSQL] Client release failed:', releaseError);
      }
    }
  }

  async exec(sql: string): Promise<void> {
    if (!this.pool) throw new Error('Database not initialized');
    await this.pool.query(sql);
  }

  async close(): Promise<void> {
    if (this.pool) {
      const pool = this.pool;
      this.pool = null;
      await pool.end();
      log.info('[PostgreSQL] Connection pool closed');
    }
  }

  // SQL dialect helpers
  now(): string {
    return 'NOW()';
  }

  date(column: string): string {
    return `DATE(${column})`;
  }

  dateSubtract(column: string, amount: number, unit: 'days' | 'hours' | 'minutes'): string {
    // Validate amount to prevent SQL injection via string interpolation
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`Invalid interval amount: ${amount}`);
    }
    return `${column} - INTERVAL '${Math.floor(amount)} ${unit}'`;
  }

  placeholder(index: number): string {
    return `$${index}`;
  }

  boolean(value: boolean): unknown {
    return value;
  }

  parseBoolean(value: unknown): boolean {
    return value === true || value === 't' || value === 'true' || value === 1;
  }

  /**
   * Convert SQLite-style ? placeholders to PostgreSQL $1, $2, etc.
   */
  private convertPlaceholders(sql: string): string {
    let index = 0;
    return sql.replace(/\?/g, () => {
      index++;
      return `$${index}`;
    });
  }
}
