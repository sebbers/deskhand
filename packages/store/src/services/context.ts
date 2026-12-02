/**
 * Shared shapes for the store services.
 *
 * Convention: every service takes a context object first, then its input.
 *   - Reads:  fn(ctx: StoreCtx, ...input)
 *   - Writes: fn(ctx: WriteCtx, input)  (safe writes and guarded executes; all go through withIdempotency, D3)
 *   - Guarded previews: previewX(ctx: StoreCtx, input) -> ServicePreview, never writes.
 * `ctx.storeId` scopes every query (D13); `ctx.now` is the store clock (never Date.now()).
 * The agent's ToolContext is a superset of WriteCtx, so tools pass their ctx straight through.
 */
import type { Database } from "../database.js";
import { StoreError } from "../errors.js";

export interface StoreCtx {
  db: Database;
  storeId: string;
  now: Date;
}

export interface WriteCtx extends StoreCtx {
  /** D3 idempotency key; replaying it returns the first result. */
  idempotencyKey: string;
  /** Who is acting. Notes written for "staff" are authored "staff", everything else "agent". */
  actor?: "agent" | "staff" | "mcp";
  /** Set by the approval path when known; stored on refunds and credits. */
  pendingActionId?: string | null;
}

/** Same shape as the agent's ActionPreview: shown on the approval card. */
export interface ServicePreview {
  summary: string;
  details: Record<string, unknown>;
}

/** An order is referenced by its human number (1042) or its uuid. */
export type OrderRef = number | string;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

/** A malformed id is just "not found" to the caller (it can't exist in this store). */
export function requireUuid(id: string, what: string): void {
  if (!isUuid(id)) throw new StoreError("not_found", `${what} not found`);
}

export function invalid(message: string, details?: Record<string, unknown>): StoreError {
  return new StoreError("invalid", message, details);
}

export function requireText(value: string, field: string, max: number): string {
  const v = value.trim();
  if (!v) throw invalid(`${field} must not be empty`);
  if (v.length > max) throw invalid(`${field} is longer than ${max} characters`);
  return v;
}

export const DAY_MS = 86_400_000;

/** UTC calendar date of a moment: "2026-12-01". */
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Whole days from date a to date b (ISO dates, b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

export function addDays(date: string, days: number): string {
  return isoDate(new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS));
}

export const actorAuthor = (ctx: WriteCtx): "staff" | "agent" => (ctx.actor === "staff" ? "staff" : "agent");
