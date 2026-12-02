/**
 * D3: every write runs through withIdempotency. The result is stored in idempotency_keys in the
 * same transaction as the write, so a write and its key commit or roll back together.
 *   - same key + same tool + same input -> the stored result, no new write
 *   - same key + different tool or input -> StoreError("conflict")
 * Concurrent calls with one key are serialised with a transaction-scoped advisory lock on
 * (store, key), so only one of them runs `fn`.
 * Tests: packages/store/test/idempotency.test.ts.
 */
import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import type { Database } from "../database.js";
import { StoreError } from "../errors.js";
import type { DB } from "../types.js";

/** JSON with object keys sorted at every level, so key order never changes the hash. */
export function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export const hashInput = (input: unknown) => createHash("sha256").update(stableStringify(input)).digest("hex");

export async function withIdempotency<R>(
  db: Database,
  storeId: string,
  key: string,
  tool: string,
  input: unknown,
  fn: (trx: Transaction<DB>) => Promise<R>,
): Promise<R> {
  if (!key || key.length > 200) throw new StoreError("invalid", "an idempotency key (1-200 chars) is required");
  const inputHash = hashInput(input);
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`${storeId}:${key}`}, 0))`.execute(trx);
    const existing = await trx
      .selectFrom("idempotency_keys")
      .select(["tool", "input_hash", "result"])
      .where("store_id", "=", storeId)
      .where("key", "=", key)
      .executeTakeFirst();
    if (existing) {
      if (existing.tool !== tool || existing.input_hash !== inputHash) {
        throw new StoreError("conflict", "this idempotency key was already used for a different request", {
          tool: existing.tool,
        });
      }
      return existing.result as R;
    }
    const result = await fn(trx);
    const json = JSON.stringify(result ?? null);
    await trx
      .insertInto("idempotency_keys")
      .values({ store_id: storeId, key, tool, input_hash: inputHash, result: json })
      .execute();
    // Return the JSON round-trip so the first call and a replay give identical values.
    return JSON.parse(json) as R;
  });
}
