/**
 * Applies migrations/*.sql in name order, each in its own transaction, once.
 * Run: npm run migrate (uses MIGRATE_DATABASE_URL, else DATABASE_URL).
 *
 * The run holds a session-level advisory lock, so it needs a direct connection: a pooler in
 * transaction mode (Neon's "-pooler" host, PgBouncer) hands each statement to whichever server
 * connection is free, and the lock and its unlock would land on different sessions.
 * MIGRATE_DATABASE_URL names that direct connection when DATABASE_URL points at a pooler.
 */
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

export const DEFAULT_DATABASE_URL = "postgres://localhost:5434/deskhand";

/** The connection migrations use: MIGRATE_DATABASE_URL, else DATABASE_URL, else the local default. */
export function migrationUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.MIGRATE_DATABASE_URL || env.DATABASE_URL || DEFAULT_DATABASE_URL;
}

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

export async function migrate(connectionString: string, log: (msg: string) => void = () => {}): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  // A connection dropped while idle must not end the process; the next query reports the failure.
  client.on("error", () => {});
  await client.connect();
  const applied: string[] = [];
  try {
    // One migrator at a time, even with several app instances starting together.
    await client.query("select pg_advisory_lock(hashtext('deskhand_migrations'))");
    await client.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const done = new Set(
      (await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name),
    );
    const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS, file), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (name) values ($1)", [file]);
        await client.query("commit");
      } catch (err) {
        await client.query("rollback");
        throw new Error(`migration ${file} failed: ${(err as Error).message}`);
      }
      applied.push(file);
      log(`applied ${file}`);
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('deskhand_migrations'))").catch(() => {});
    await client.end();
  }
  return applied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate(migrationUrl(), console.log)
    .then((applied) => console.log(applied.length ? `done (${applied.length})` : "up to date"))
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
}
