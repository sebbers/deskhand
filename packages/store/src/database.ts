import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { DB } from "./types.js";

// bigint (int8) arrives from node-postgres as a string. Money is bigint cents (D1), so parse
// it to a number, but refuse anything outside the safe-integer range rather than lose cents.
pg.types.setTypeParser(pg.types.builtins.INT8, (value: string) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`bigint ${value} is outside the safe integer range`);
  return n;
});
// Calendar dates stay ISO strings ("2026-11-17"). A Date object would shift with the time zone.
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);

export type Database = Kysely<DB>;

/**
 * The connection pool. A hosted database may drop idle connections (Neon suspends an idle
 * database after a few minutes); node-postgres reports that as an "error" event on the pool, and
 * an event nobody listens to would end the process. The pool has already discarded the broken
 * client by then and opens a new connection for the next query, so the listener only reports.
 * TLS comes from the connection string (`sslmode=require`). Test: test/pool.test.ts.
 */
export function createPool(connectionString: string, max = 10, onError: (err: Error) => void = () => {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max,
    // Idle clients are closed well before a host would drop them.
    idleTimeoutMillis: 10_000,
    // A suspended database takes a moment to wake; wait for it rather than hang forever.
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
  });
  pool.on("error", onError);
  return pool;
}

export function createDb(pool: pg.Pool): Database {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
