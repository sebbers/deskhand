/**
 * The pool survives the database dropping its connections (a hosted database that suspends when
 * idle does this): no unhandled "error" event, and the next query opens a new connection.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, migrationUrl } from "../src/index.js";
import { ADMIN_URL, createTestDb, type TestDb } from "../src/testing.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.drop());

/** Ends every other connection to the test database, as a suspend or a failover would. */
async function dropConnections() {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const name = new URL(t.url).pathname.slice(1);
  const r = await admin.query(
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
    [name],
  );
  await admin.end();
  return r.rowCount ?? 0;
}

describe("createPool", () => {
  it("reports a dropped idle connection to its listener and serves the next query on a new one", async () => {
    const errors: Error[] = [];
    const pool = createPool(t.url, 3, (err) => errors.push(err));
    try {
      const before = await pool.query<{ pid: number }>("select pg_backend_pid() as pid");
      expect(pool.idleCount).toBe(1);
      expect(await dropConnections()).toBeGreaterThanOrEqual(1);
      // The server's goodbye reaches the idle client; the pool discards it and tells the listener.
      await expect.poll(() => errors.length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
      expect(pool.totalCount).toBe(0);

      const after = await pool.query<{ pid: number }>("select pg_backend_pid() as pid");
      expect(after.rows[0]!.pid).not.toBe(before.rows[0]!.pid);
      // Several at once, as the first page load after a suspend does.
      const many = await Promise.all([1, 2, 3, 4].map((n) => pool.query<{ n: number }>("select $1::int as n", [n])));
      expect(many.map((r) => r.rows[0]!.n)).toEqual([1, 2, 3, 4]);
    } finally {
      await pool.end();
    }
  });

  it("has a listener even when none is given, so a dropped connection can't end the process", async () => {
    const pool = createPool(t.url, 2);
    try {
      expect(pool.listenerCount("error")).toBe(1);
      await pool.query("select 1");
      await dropConnections();
      await expect.poll(() => pool.totalCount, { timeout: 5000 }).toBe(0);
      expect((await pool.query<{ ok: number }>("select 1 as ok")).rows[0]!.ok).toBe(1);
    } finally {
      await pool.end();
    }
  });
});

describe("migrationUrl", () => {
  it("prefers MIGRATE_DATABASE_URL (a direct connection), then DATABASE_URL, then the local default", () => {
    expect(migrationUrl({ MIGRATE_DATABASE_URL: "postgres://direct/db", DATABASE_URL: "postgres://pooler/db" })).toBe(
      "postgres://direct/db",
    );
    expect(migrationUrl({ DATABASE_URL: "postgres://pooler/db" })).toBe("postgres://pooler/db");
    expect(migrationUrl({ MIGRATE_DATABASE_URL: "", DATABASE_URL: "postgres://one/db" })).toBe("postgres://one/db");
    expect(migrationUrl({})).toBe("postgres://localhost:5434/deskhand");
  });
});
