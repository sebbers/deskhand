/**
 * License writes.
 *   - revoke_license (guarded): active -> revoked, every active activation deactivated (frees all
 *     seats; a revoked license takes no new activations). The reason is kept as a note on the
 *     order. Revoking a revoked license is StoreError("invalid").
 *   - change_seats (guarded): new seat count must be 1..100, differ from the current one, and be
 *     >= active activations. Increasing seats is free in v1 (no charge is created).
 *   - deactivate_activation (safe write): frees one seat.
 * Tests: packages/store/test/licenses.test.ts.
 */
import { sql } from "kysely";
import type { Database } from "../database.js";
import { notFound } from "../errors.js";
import {
  actorAuthor,
  invalid,
  requireText,
  requireUuid,
  type ServicePreview,
  type StoreCtx,
  type WriteCtx,
} from "./context.js";
import { withIdempotency } from "./idempotency.js";
import { MAX_SEATS } from "./policy.js";

async function loadLicense(db: Database, storeId: string, licenseId: string, lock: boolean) {
  requireUuid(licenseId, "license");
  let q = db
    .selectFrom("licenses")
    .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
    .innerJoin("orders", "orders.id", "order_items.order_id")
    .innerJoin("products", "products.id", "order_items.product_id")
    .innerJoin("customers", "customers.id", "licenses.customer_id")
    .select([
      "licenses.id",
      "licenses.key",
      "licenses.status",
      "licenses.seats",
      "licenses.customer_id",
      "orders.id as order_id",
      "orders.number as order_number",
      "products.name as product",
      "customers.name as customer_name",
    ])
    .where("licenses.store_id", "=", storeId)
    .where("licenses.id", "=", licenseId);
  if (lock) q = q.forUpdate("licenses");
  const l = await q.executeTakeFirst();
  if (!l) throw notFound("license");
  const { used } = await db
    .selectFrom("activations")
    .select(sql<number>`count(*)`.as("used"))
    .where("store_id", "=", storeId)
    .where("license_id", "=", licenseId)
    .where("deactivated_at", "is", null)
    .executeTakeFirstOrThrow();
  return { ...l, seatsUsed: used };
}

// ---------------------------------------------------------------------------------------------
// revoke_license

export interface RevokeInput {
  licenseId: string;
  reason: string;
}

function validateRevoke(l: { status: string; key: string }, input: RevokeInput) {
  requireText(input.reason, "reason", 500);
  if (l.status === "revoked") throw invalid(`license ${l.key} is already revoked`);
}

export async function previewRevokeLicense(ctx: StoreCtx, input: RevokeInput): Promise<ServicePreview> {
  const l = await loadLicense(ctx.db, ctx.storeId, input.licenseId, false);
  validateRevoke(l, input);
  return {
    summary: `Revoke license ${l.key} (${l.product}) for ${l.customer_name}, order ${l.order_number}`,
    details: {
      customer: l.customer_name,
      orderNumber: l.order_number,
      licenseKey: l.key,
      product: l.product,
      seats: l.seats,
      activeActivationsToDeactivate: l.seatsUsed,
      reason: input.reason,
    },
  };
}

export async function executeRevokeLicense(ctx: WriteCtx, input: RevokeInput) {
  const { storeId, now } = ctx;
  const clean = { licenseId: input.licenseId, reason: input.reason.trim() };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "revoke_license", clean, async (trx) => {
    const l = await loadLicense(trx, storeId, clean.licenseId, true);
    validateRevoke(l, clean);
    await trx
      .updateTable("licenses")
      .set({ status: "revoked", revoked_at: now })
      .where("store_id", "=", storeId)
      .where("id", "=", l.id)
      .execute();
    const freed = await trx
      .updateTable("activations")
      .set({ deactivated_at: now })
      .where("store_id", "=", storeId)
      .where("license_id", "=", l.id)
      .where("deactivated_at", "is", null)
      .executeTakeFirst();
    await trx
      .insertInto("notes")
      .values({
        store_id: storeId,
        customer_id: l.customer_id,
        order_id: l.order_id,
        author: actorAuthor(ctx),
        body: `License ${l.key} revoked: ${clean.reason}`,
        created_at: now,
      })
      .execute();
    return {
      licenseId: l.id,
      key: l.key,
      status: "revoked" as const,
      activationsDeactivated: Number(freed.numUpdatedRows),
      summary: `Revoked license ${l.key} (order ${l.order_number})`,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// change_seats

export interface ChangeSeatsInput {
  licenseId: string;
  seats: number;
}

function validateSeats(l: { status: string; key: string; seats: number; seatsUsed: number }, seats: number) {
  if (!Number.isSafeInteger(seats) || seats < 1 || seats > MAX_SEATS) {
    throw invalid(`seats must be an integer from 1 to ${MAX_SEATS}`);
  }
  if (l.status !== "active") throw invalid(`license ${l.key} is revoked; seats can't be changed`);
  if (seats === l.seats) throw invalid(`license ${l.key} already has ${seats} seats`);
  if (seats < l.seatsUsed) {
    throw invalid(
      `license ${l.key} has ${l.seatsUsed} active activations; deactivate some before going down to ${seats} seats`,
      { seatsUsed: l.seatsUsed },
    );
  }
}

export async function previewChangeSeats(ctx: StoreCtx, input: ChangeSeatsInput): Promise<ServicePreview> {
  const l = await loadLicense(ctx.db, ctx.storeId, input.licenseId, false);
  validateSeats(l, input.seats);
  return {
    summary: `Change license ${l.key} for ${l.customer_name} from ${l.seats} to ${input.seats} seats (no charge)`,
    details: {
      customer: l.customer_name,
      orderNumber: l.order_number,
      licenseKey: l.key,
      product: l.product,
      fromSeats: l.seats,
      toSeats: input.seats,
      seatsUsed: l.seatsUsed,
      chargeCents: 0,
      policyNotes: ["Seat changes are free in v1; no payment or refund is created."],
    },
  };
}

export async function executeChangeSeats(ctx: WriteCtx, input: ChangeSeatsInput) {
  const { storeId } = ctx;
  const clean = { licenseId: input.licenseId, seats: input.seats };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "change_seats", clean, async (trx) => {
    const l = await loadLicense(trx, storeId, clean.licenseId, true);
    validateSeats(l, clean.seats);
    await trx
      .updateTable("licenses")
      .set({ seats: clean.seats })
      .where("store_id", "=", storeId)
      .where("id", "=", l.id)
      .execute();
    return {
      licenseId: l.id,
      key: l.key,
      fromSeats: l.seats,
      seats: clean.seats,
      seatsUsed: l.seatsUsed,
      summary: `License ${l.key} now has ${clean.seats} seats (was ${l.seats})`,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// deactivate_activation (safe write)

export async function deactivateActivation(ctx: WriteCtx, input: { activationId: string }) {
  const { storeId, now } = ctx;
  requireUuid(input.activationId, "activation");
  const clean = { activationId: input.activationId };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "deactivate_activation", clean, async (trx) => {
    const a = await trx
      .selectFrom("activations")
      .innerJoin("licenses", "licenses.id", "activations.license_id")
      .select(["activations.id", "activations.deactivated_at", "licenses.id as license_id", "licenses.key"])
      .where("activations.store_id", "=", storeId)
      .where("activations.id", "=", clean.activationId)
      .forUpdate("activations")
      .executeTakeFirst();
    if (!a) throw notFound("activation");
    if (a.deactivated_at) throw invalid("this activation is already deactivated");
    await trx
      .updateTable("activations")
      .set({ deactivated_at: now })
      .where("store_id", "=", storeId)
      .where("id", "=", a.id)
      .execute();
    const { used } = await trx
      .selectFrom("activations")
      .select(sql<number>`count(*)`.as("used"))
      .where("store_id", "=", storeId)
      .where("license_id", "=", a.license_id)
      .where("deactivated_at", "is", null)
      .executeTakeFirstOrThrow();
    return {
      activationId: a.id,
      licenseId: a.license_id,
      key: a.key,
      seatsUsed: used,
      summary: `Deactivated one activation on license ${a.key}`,
    };
  });
}
