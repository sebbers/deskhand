/**
 * Store rows themselves (not their contents): what the API needs to show a demo store and to
 * replace one on reset. Contents are created by seedStore and removed by the cascade.
 */
import { sql } from "kysely";
import type { Database } from "./database.js";

export interface StoreInfo {
  id: string;
  name: string;
  isDemo: boolean;
  expiresAt: Date | null;
  createdAt: Date;
}

export async function getStoreInfo(db: Database, storeId: string): Promise<StoreInfo | null> {
  const row = await db
    .selectFrom("stores")
    .select(["id", "name", "is_demo", "expires_at", "created_at"])
    .where("id", "=", storeId)
    .executeTakeFirst();
  if (!row) return null;
  return { id: row.id, name: row.name, isDemo: row.is_demo, expiresAt: row.expires_at, createdAt: row.created_at };
}

/**
 * Deletes one demo store and everything in it (session reset). Like purgeExpiredStores, it sets
 * deskhand.purging so the append-only run_events rows may cascade. Non-demo stores are kept.
 */
export async function deleteDemoStore(db: Database, storeId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await sql`set local deskhand.purging = 'on'`.execute(trx);
    const rows = await trx
      .deleteFrom("stores")
      .where("id", "=", storeId)
      .where("is_demo", "=", true)
      .returning("id")
      .execute();
    return rows.length > 0;
  });
}

/** Demo stores that haven't expired yet: the demo's global cap counts these. */
export async function countLiveDemoStores(db: Database, now: Date): Promise<number> {
  const row = await db
    .selectFrom("stores")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("is_demo", "=", true)
    .where("expires_at", ">", now)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}
