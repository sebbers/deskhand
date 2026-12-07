/** A fresh, migrated database per test file. TEST_DATABASE_URL points at an admin connection. */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { createDb, createPool, type Database } from "./database.js";
import { migrate } from "./migrate.js";

export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? "postgres://localhost:5434/postgres";

export interface TestDb {
  url: string;
  pool: pg.Pool;
  db: Database;
  drop: () => Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const name = `deskhand_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  await migrate(url.toString());
  const pool = createPool(url.toString(), 20);
  // drop() ends the pool and then drops the database with (force). A connection that is still
  // closing when the server terminates it emits an "error" event (57P01) on a client the pool has
  // already let go of, which nothing listens to: vitest reports it as an unhandled error and
  // fails the run. Listen on every client, and ignore connection errors once drop() has started.
  let dropping = false;
  pool.on("connect", (client) => {
    client.on("error", (err) => {
      if (!dropping) throw err;
    });
  });
  return {
    url: url.toString(),
    pool,
    db: createDb(pool),
    drop: async () => {
      dropping = true;
      await pool.end();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}
