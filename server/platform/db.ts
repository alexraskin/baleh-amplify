import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import pg from "pg";

/*
 * A small D1-shaped API over the Amplify Gen 3 Postgres backend, so route code keeps its
 * prepare/bind/first/all/run/batch calls. SQL is Postgres; `?1` and `?` placeholders are
 * rewritten to `$1`. db-js logs in as the owner role, which RLS doesn't filter: every
 * route checks access itself (server/rooms.ts).
 */

// D1 returned counts and sums as numbers; node-postgres returns int8 and numeric as strings.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (value) => Number(value));

type Queryable = Pick<pg.Pool, "query"> | pg.PoolClient;

export interface RunResult<T = Record<string, unknown>> {
  results: T[];
  meta: { changes: number };
}

/** Rewrites `?1`/`?` placeholders as `$1`. Text in single quotes is left alone. */
export function toPostgres(sql: string): string {
  let next = 0;
  let out = "";
  let quoted = false;
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i]!;
    if (char === "'") quoted = !quoted;
    if (char !== "?" || quoted) {
      out += char;
      continue;
    }
    const digits = /^\d+/.exec(sql.slice(i + 1))?.[0];
    if (digits) {
      out += `$${digits}`;
      i += digits.length;
    } else {
      out += `$${++next}`;
    }
  }
  return out;
}

export class Statement {
  private readonly db: Database;
  readonly sql: string;
  readonly params: unknown[];

  constructor(db: Database, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params: unknown[]): Statement {
    return new Statement(this.db, this.sql, params);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const { results } = await this.all<T>();
    return results[0] ?? null;
  }

  all<T = Record<string, unknown>>(): Promise<RunResult<T>> {
    return this.db.execute<T>(this, this.db.client);
  }

  run<T = Record<string, unknown>>(): Promise<RunResult<T>> {
    return this.all<T>();
  }
}

export class Database {
  readonly client: Queryable;

  constructor(client: Queryable) {
    this.client = client;
  }

  prepare(sql: string): Statement {
    return new Statement(this, toPostgres(sql));
  }

  async execute<T>(statement: Statement, client: Queryable): Promise<RunResult<T>> {
    const result = await client.query(statement.sql, statement.params);
    return { results: result.rows as T[], meta: { changes: result.rowCount ?? 0 } };
  }

  /** Runs the statements in order in one transaction, like D1's batch. */
  async batch<T = unknown>(statements: Statement[]): Promise<RunResult<T>[]> {
    return this.transaction(async (tx) => {
      const results: RunResult<T>[] = [];
      for (const statement of statements) results.push(await tx.execute<T>(statement, tx.client));
      return results;
    });
  }

  async transaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
    if (!(this.client instanceof pg.Pool)) return work(this); // already in one
    const client = await this.client.connect();
    try {
      await client.query("begin");
      const result = await work(new Database(client));
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

let pool: Promise<pg.Pool> | undefined;

/**
 * The process-wide pool, built on first use: the connector reads AMPLIFY_BACKEND_URL (local
 * stack) or AMPLIFY_BACKEND_BRANCH_ARN (deployed), and mints short-lived passwords itself.
 */
export function getPool(): Promise<pg.Pool> {
  pool ??= (async () => {
    const config = await createDatabaseConnector().pgConfig();
    // Each server instance handles one request at a time; a few connections are plenty and
    // keep many instances under the backend's connection limit.
    return new pg.Pool({ ...config, max: 3 });
  })();
  return pool;
}

export async function getDatabase(): Promise<Database> {
  return new Database(await getPool());
}
