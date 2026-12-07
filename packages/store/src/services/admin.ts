/**
 * Paginated lists for the admin pages (docs/API.md "Store data"). Same rules as lookups.ts: every
 * query is filtered by ctx.storeId (D13), money is integer cents (D1), customer text comes back raw
 * (the UI renders it as text). Pages use keyset cursors: an opaque base64url string encoding the
 * sort key of the last item, so pages stay stable while rows are added.
 * Tests: apps/api/test/store-routes.test.ts.
 */
import { sql } from "kysely";
import { StoreError } from "../errors.js";
import { isUuid, requireUuid, type StoreCtx } from "./context.js";
import { duplicateChargeState, orderAge } from "./policy.js";

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PageInput {
  limit?: number | null;
  cursor?: string | null;
}

const clamp = (limit: number | null | undefined, def: number, max: number) =>
  Math.min(Math.max(Math.trunc(limit ?? def), 1), max);

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const likePattern = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function encodeCursor(key: (string | number)[]): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
}

/** Decodes a cursor made by encodeCursor with the given element types; anything else is `invalid`. */
export function decodeCursor<T extends (string | number)[]>(cursor: string, types: ("string" | "number")[]): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new StoreError("invalid", "invalid cursor");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== types.length ||
    parsed.some((v, i) => typeof v !== types[i] || (typeof v === "string" && v.length > 500))
  ) {
    throw new StoreError("invalid", "invalid cursor");
  }
  // Every cursor here ends with a row id.
  if (!isUuid(String(parsed[parsed.length - 1]))) throw new StoreError("invalid", "invalid cursor");
  return parsed as T;
}

// ---------------------------------------------------------------------------------------------
// Customers: by name, then id.

export async function listCustomersPage(ctx: StoreCtx, input: PageInput & { q?: string | null } = {}) {
  const n = clamp(input.limit, 50, 100);
  let q = ctx.db
    .selectFrom("customers")
    .select((eb) => [
      "customers.id",
      "customers.name",
      "customers.email",
      "customers.created_at",
      eb
        .selectFrom("orders")
        .select(sql<number>`count(*)`.as("c"))
        .whereRef("orders.customer_id", "=", "customers.id")
        .where("orders.store_id", "=", ctx.storeId)
        .as("order_count"),
      eb
        .selectFrom("orders")
        .select(sql<number>`coalesce(sum(total_cents), 0)::bigint`.as("t"))
        .whereRef("orders.customer_id", "=", "customers.id")
        .where("orders.store_id", "=", ctx.storeId)
        .as("total_spent"),
    ])
    .where("customers.store_id", "=", ctx.storeId);
  const search = input.q?.trim();
  if (search) {
    const pattern = likePattern(search);
    q = q.where(sql<boolean>`(lower(customers.name) like ${pattern} or lower(customers.email::text) like ${pattern})`);
  }
  if (input.cursor) {
    const [name, id] = decodeCursor<[string, string]>(input.cursor, ["string", "string"]);
    q = q.where(sql<boolean>`(customers.name, customers.id) > (${name}, ${id}::uuid)`);
  }
  const rows = await q
    .orderBy("customers.name")
    .orderBy("customers.id")
    .limit(n + 1)
    .execute();
  const page = rows.slice(0, n);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      orderCount: r.order_count ?? 0,
      totalSpentCents: r.total_spent ?? 0,
      createdAt: iso(r.created_at),
    })),
    nextCursor: rows.length > n && last ? encodeCursor([last.name, last.id]) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Orders: newest first (created_at desc, id desc).

export async function listOrdersPage(
  ctx: StoreCtx,
  input: PageInput & { q?: string | null; customerId?: string | null } = {},
) {
  const { db, storeId, now } = ctx;
  const n = clamp(input.limit, 50, 100);
  let q = db
    .selectFrom("orders")
    .innerJoin("customers", "customers.id", "orders.customer_id")
    .select([
      "orders.id",
      "orders.number",
      "orders.created_at",
      "orders.total_cents",
      "customers.id as customer_id",
      "customers.name as customer_name",
      sql<number>`(select coalesce(sum(r.amount_cents), 0)::bigint from refunds r join payments p on p.id = r.payment_id where p.order_id = orders.id and r.store_id = orders.store_id)`.as(
        "refunded_cents",
      ),
    ])
    .where("orders.store_id", "=", storeId);
  if (input.customerId) {
    requireUuid(input.customerId, "customer");
    // D13: another store's customer is "not found", not an empty list.
    const c = await db
      .selectFrom("customers")
      .select("id")
      .where("store_id", "=", storeId)
      .where("id", "=", input.customerId)
      .executeTakeFirst();
    if (!c) throw new StoreError("not_found", "customer not found");
    q = q.where("orders.customer_id", "=", input.customerId);
  }
  const search = input.q?.trim();
  if (search) {
    const pattern = likePattern(search);
    const number = /^#?\d{1,9}$/.test(search) ? Number(search.replace("#", "")) : null;
    q = q.where((eb) =>
      eb.or([
        ...(number !== null ? [eb("orders.number", "=", number)] : []),
        sql<boolean>`lower(customers.name) like ${pattern}`,
        sql<boolean>`lower(customers.email::text) like ${pattern}`,
      ]),
    );
  }
  if (input.cursor) {
    const [createdAt, id] = decodeCursor<[string, string]>(input.cursor, ["string", "string"]);
    const at = new Date(createdAt);
    if (Number.isNaN(at.getTime())) throw new StoreError("invalid", "invalid cursor");
    q = q.where(sql<boolean>`(orders.created_at, orders.id) < (${at}, ${id}::uuid)`);
  }
  const rows = await q
    .orderBy("orders.created_at", "desc")
    .orderBy("orders.id", "desc")
    .limit(n + 1)
    .execute();
  const page = rows.slice(0, n);
  const payments = page.length
    ? await db
        .selectFrom("payments")
        .select(["id", "order_id", "captured_at", "amount_cents"])
        .where("store_id", "=", storeId)
        .where(
          "order_id",
          "in",
          page.map((r) => r.id),
        )
        .execute()
    : [];
  const byOrder = new Map<string, { id: string; captured_at: Date; amount_cents: number }[]>();
  for (const p of payments) {
    const list = byOrder.get(p.order_id) ?? [];
    list.push(p);
    byOrder.set(p.order_id, list);
  }
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      // Same rule as getOrder and previewRefund (policy.ts), so the list, the page and the card agree.
      const duplicate = duplicateChargeState(byOrder.get(r.id) ?? [], r.total_cents, r.refunded_cents).state;
      return {
        id: r.id,
        number: r.number,
        customer: { id: r.customer_id, name: r.customer_name },
        totalCents: r.total_cents,
        refundedCents: r.refunded_cents,
        createdAt: iso(r.created_at),
        flags: {
          duplicateCharge: duplicate !== "none",
          duplicateChargeRefunded: duplicate === "refunded",
          withinRefundWindow: orderAge(r.created_at, now).withinRefundWindow,
        },
      };
    }),
    nextCursor: rows.length > n && last ? encodeCursor([last.created_at.toISOString(), last.id]) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Subscriptions: by period end (soonest first), then id.

export async function listSubscriptionsPage(
  ctx: StoreCtx,
  input: PageInput & { status?: "active" | "canceled" | null } = {},
) {
  const n = clamp(input.limit, 50, 100);
  let q = ctx.db
    .selectFrom("subscriptions")
    .innerJoin("products", "products.id", "subscriptions.product_id")
    .innerJoin("customers", "customers.id", "subscriptions.customer_id")
    .leftJoin("orders", "orders.id", "subscriptions.order_id")
    .select([
      "subscriptions.id",
      "subscriptions.status",
      "subscriptions.cancel_at_period_end",
      "subscriptions.current_period_start",
      "subscriptions.current_period_end",
      "subscriptions.canceled_at",
      "subscriptions.price_cents",
      "products.name as product",
      "customers.id as customer_id",
      "customers.name as customer_name",
      "customers.email as customer_email",
      "orders.number as order_number",
    ])
    .where("subscriptions.store_id", "=", ctx.storeId);
  if (input.status) q = q.where("subscriptions.status", "=", input.status);
  if (input.cursor) {
    const [end, id] = decodeCursor<[string, string]>(input.cursor, ["string", "string"]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new StoreError("invalid", "invalid cursor");
    q = q.where(sql<boolean>`(subscriptions.current_period_end, subscriptions.id) > (${end}::date, ${id}::uuid)`);
  }
  const rows = await q
    .orderBy("subscriptions.current_period_end")
    .orderBy("subscriptions.id")
    .limit(n + 1)
    .execute();
  const page = rows.slice(0, n);
  const last = page[page.length - 1];
  return {
    items: page.map((s) => ({
      id: s.id,
      product: s.product,
      customer: { id: s.customer_id, name: s.customer_name, email: s.customer_email },
      orderNumber: s.order_number,
      status: s.status,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      priceCents: s.price_cents,
      currentPeriodStart: s.current_period_start,
      currentPeriodEnd: s.current_period_end,
      canceledAt: iso(s.canceled_at),
    })),
    nextCursor: rows.length > n && last ? encodeCursor([last.current_period_end, last.id]) : null,
  };
}

/**
 * Of these order numbers, the ones that still have money that could be refunded (paid minus
 * refunded is above zero), in the order given; then up to `extra` other such orders, newest
 * first. The demo checklist uses it to pick an order its refund steps can still act on.
 */
export async function refundableOrderNumbers(
  ctx: StoreCtx,
  preferred: readonly number[],
  extra = 2,
): Promise<number[]> {
  const { db, storeId } = ctx;
  const hasMoneyLeft = sql<boolean>`
    (select coalesce(sum(p.amount_cents), 0) from payments p where p.order_id = orders.id and p.store_id = ${storeId})
    > (select coalesce(sum(r.amount_cents), 0) from refunds r join payments p on p.id = r.payment_id
       where p.order_id = orders.id and r.store_id = ${storeId})`;
  const numbers = (q: { where: "preferred" | "any" }) => {
    let query = db
      .selectFrom("orders")
      .select("orders.number")
      .where("orders.store_id", "=", storeId)
      .where(hasMoneyLeft);
    if (q.where === "preferred") query = query.where("orders.number", "in", [...preferred]);
    return query
      .orderBy("orders.created_at", "desc")
      .orderBy("orders.number", "desc")
      .limit(preferred.length + extra)
      .execute();
  };
  const [wanted, newest] = await Promise.all([
    preferred.length ? numbers({ where: "preferred" }) : [],
    numbers({ where: "any" }),
  ]);
  const open = new Set(wanted.map((r) => r.number));
  const first = preferred.filter((n) => open.has(n));
  const rest = newest.map((r) => r.number).filter((n) => !preferred.includes(n));
  return [...first, ...rest.slice(0, extra)];
}
