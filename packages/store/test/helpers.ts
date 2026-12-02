import type { Database } from "../src/database.js";

export const AS_OF = "2026-12-01";
export const NOW = new Date("2026-12-01T12:00:00Z");

const TABLES = [
  "customers",
  "orders",
  "payments",
  "refunds",
  "subscriptions",
  "licenses",
  "activations",
  "credits",
  "notes",
  "outbox_emails",
  "idempotency_keys",
] as const;

/** Row counts of every store table, to prove a call wrote nothing. */
export async function rowCounts(db: Database): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const r = await db.selectFrom(t).select(db.fn.countAll<number>().as("c")).executeTakeFirstOrThrow();
    out[t] = Number(r.c);
  }
  return out;
}

export async function orderIds(db: Database, storeId: string, number: number) {
  const o = await db
    .selectFrom("orders")
    .select(["id", "customer_id"])
    .where("store_id", "=", storeId)
    .where("number", "=", number)
    .executeTakeFirstOrThrow();
  const payments = await db
    .selectFrom("payments")
    .select(["id", "amount_cents"])
    .where("order_id", "=", o.id)
    .orderBy("captured_at")
    .execute();
  const licenses = await db
    .selectFrom("licenses")
    .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
    .select(["licenses.id", "licenses.key"])
    .where("order_items.order_id", "=", o.id)
    .execute();
  const subs = await db.selectFrom("subscriptions").select("id").where("order_id", "=", o.id).execute();
  return {
    orderId: o.id,
    customerId: o.customer_id,
    paymentIds: payments.map((p) => p.id),
    licenseIds: licenses.map((l) => l.id),
    subscriptionIds: subs.map((s) => s.id),
  };
}
