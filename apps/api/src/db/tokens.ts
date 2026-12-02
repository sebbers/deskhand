/**
 * Demo sessions and MCP bearer tokens. Both are random 32-byte tokens handed to the client once;
 * only their sha256 is stored, so a database leak doesn't hand out sessions (D11 spirit).
 * Every row is tied to a store and goes with it (on delete cascade).
 */
import { createHash, randomBytes } from "node:crypto";
import type { Database } from "@deskhand/store";

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest();

export interface SessionRow {
  id: string;
  storeId: string;
  expiresAt: Date;
}

export async function createSession(
  db: Database,
  input: { storeId: string; expiresAt: Date },
): Promise<{ token: string; session: SessionRow }> {
  const token = newToken();
  const row = await db
    .insertInto("sessions")
    .values({ token_hash: hashToken(token), store_id: input.storeId, expires_at: input.expiresAt })
    .returning(["id", "store_id", "expires_at"])
    .executeTakeFirstOrThrow();
  return { token, session: { id: row.id, storeId: row.store_id, expiresAt: row.expires_at } };
}

/** The live session for a cookie token, or null (unknown, expired, or its store is gone). */
export async function findSession(db: Database, token: string, now: Date): Promise<SessionRow | null> {
  const row = await db
    .selectFrom("sessions")
    .select(["id", "store_id", "expires_at"])
    .where("token_hash", "=", hashToken(token))
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return row ? { id: row.id, storeId: row.store_id, expiresAt: row.expires_at } : null;
}

/** Points a session at a new store (reset). */
export async function moveSession(
  db: Database,
  sessionId: string,
  input: { storeId: string; expiresAt: Date },
): Promise<void> {
  await db
    .updateTable("sessions")
    .set({ store_id: input.storeId, expires_at: input.expiresAt })
    .where("id", "=", sessionId)
    .execute();
}

export async function createMcpToken(
  db: Database,
  input: { storeId: string; expiresAt: Date },
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  await db
    .insertInto("mcp_tokens")
    .values({ token_hash: hashToken(token), store_id: input.storeId, expires_at: input.expiresAt })
    .execute();
  return { token, expiresAt: input.expiresAt };
}

/** The store an MCP bearer token is scoped to, or null (unknown or expired). */
export async function findMcpTokenStore(db: Database, token: string, now: Date): Promise<string | null> {
  const row = await db
    .selectFrom("mcp_tokens")
    .select("store_id")
    .where("token_hash", "=", hashToken(token))
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return row?.store_id ?? null;
}
