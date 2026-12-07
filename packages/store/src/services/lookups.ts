/**
 * Read services. Every query is filtered by ctx.storeId; an id from another store is "not found"
 * (D13, packages/store/test/isolation.test.ts). Results are plain JSON-ready data with ISO date
 * strings; customer-written fields (names, order notes, support text, machine names) are returned
 * raw here and wrapped with untrusted() by the agent's tools (D6).
 * Lists are capped; results say `truncated: true` when there was more.
 */
import { sql } from "kysely";
import type { Database } from "../database.js";
import { StoreError, notFound } from "../errors.js";
import { isUuid, requireUuid, type OrderRef, type StoreCtx } from "./context.js";
import { duplicateChargeState, duplicatePaymentIds, orderAge, proration } from "./policy.js";

const clampLimit = (limit: number | null | undefined, def: number, max: number) =>
  Math.min(Math.max(Math.trunc(limit ?? def), 1), max);

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const likePattern = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const seatsUsedSql = sql<number>`(select count(*) from activations a where a.license_id = licenses.id and a.store_id = licenses.store_id and a.deactivated_at is null)`;

const refundedForOrderSql = sql<number>`(select coalesce(sum(r.amount_cents), 0)::bigint from refunds r join payments p on p.id = r.payment_id where p.order_id = orders.id and r.store_id = orders.store_id)`;

const productsForOrderSql = sql<string>`(select string_agg(pr.name, ', ' order by pr.name) from order_items oi join products pr on pr.id = oi.product_id where oi.order_id = orders.id and oi.store_id = orders.store_id)`;

// ---------------------------------------------------------------------------------------------
// Customers

export async function findCustomers(ctx: StoreCtx, query: string, limit?: number | null) {
  const q = query.trim();
  if (!q) throw new StoreError("invalid", "query must not be empty");
  const n = clampLimit(limit, 10, 25);
  const pattern = likePattern(q);
  const rows = await ctx.db
    .selectFrom("customers")
    .select((eb) => [
      "customers.id",
      "customers.name",
      "customers.email",
      eb
        .selectFrom("orders")
        .select(sql<number>`count(*)`.as("c"))
        .whereRef("orders.customer_id", "=", "customers.id")
        .where("orders.store_id", "=", ctx.storeId)
        .as("order_count"),
    ])
    .where("customers.store_id", "=", ctx.storeId)
    .where(sql<boolean>`(lower(customers.name) like ${pattern} or lower(customers.email::text) like ${pattern})`)
    .orderBy("customers.name")
    .orderBy("customers.email")
    .limit(n + 1)
    .execute();
  return {
    items: rows.slice(0, n).map((r) => ({ id: r.id, name: r.name, email: r.email, orderCount: r.order_count ?? 0 })),
    truncated: rows.length > n,
  };
}

async function customerRow(db: Database, storeId: string, id: string) {
  requireUuid(id, "customer");
  const c = await db
    .selectFrom("customers")
    .select(["id", "name", "email", "created_at"])
    .where("store_id", "=", storeId)
    .where("id", "=", id)
    .executeTakeFirst();
  if (!c) throw notFound("customer");
  return c;
}

export async function getCustomer(ctx: StoreCtx, customerId: string) {
  const { db, storeId } = ctx;
  const c = await customerRow(db, storeId, customerId);
  const [orders, totals, subscriptions, licenses, credits, notes, messages] = await Promise.all([
    db
      .selectFrom("orders")
      .select(["id", "number", "created_at", "total_cents", refundedForOrderSql.as("refunded_cents")])
      .select(productsForOrderSql.as("products"))
      .where("store_id", "=", storeId)
      .where("customer_id", "=", c.id)
      .orderBy("created_at", "desc")
      .limit(10)
      .execute(),
    db
      .selectFrom("orders")
      .select([sql<number>`count(*)`.as("count"), sql<number>`coalesce(sum(total_cents), 0)::bigint`.as("total")])
      .where("store_id", "=", storeId)
      .where("customer_id", "=", c.id)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("subscriptions")
      .innerJoin("products", "products.id", "subscriptions.product_id")
      .select([
        "subscriptions.id",
        "products.name as product",
        "subscriptions.status",
        "subscriptions.cancel_at_period_end",
        "subscriptions.current_period_end",
        "subscriptions.price_cents",
      ])
      .where("subscriptions.store_id", "=", storeId)
      .where("subscriptions.customer_id", "=", c.id)
      .orderBy("subscriptions.current_period_start", "desc")
      .limit(10)
      .execute(),
    db
      .selectFrom("licenses")
      .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
      .innerJoin("products", "products.id", "order_items.product_id")
      .innerJoin("orders", "orders.id", "order_items.order_id")
      .select([
        "licenses.id",
        "licenses.key",
        "products.name as product",
        "licenses.status",
        "licenses.seats",
        "orders.number as order_number",
        seatsUsedSql.as("seats_used"),
      ])
      .where("licenses.store_id", "=", storeId)
      .where("licenses.customer_id", "=", c.id)
      .orderBy("orders.number", "desc")
      .limit(10)
      .execute(),
    db
      .selectFrom("credits")
      .select(["amount_cents", "reason", "created_at"])
      .where("store_id", "=", storeId)
      .where("customer_id", "=", c.id)
      .orderBy("created_at", "desc")
      .execute(),
    db
      .selectFrom("notes")
      .leftJoin("orders", "orders.id", "notes.order_id")
      .select(["notes.author", "notes.body", "notes.created_at", "orders.number as order_number"])
      .where("notes.store_id", "=", storeId)
      .where((eb) => eb.or([eb("notes.customer_id", "=", c.id), eb("orders.customer_id", "=", c.id)]))
      .orderBy("notes.created_at", "desc")
      .limit(10)
      .execute(),
    db
      .selectFrom("support_messages")
      .select(["id", "subject", "body", "received_at", "status"])
      .where("store_id", "=", storeId)
      .where("customer_id", "=", c.id)
      .orderBy("received_at", "desc")
      .limit(5)
      .execute(),
  ]);
  return {
    id: c.id,
    name: c.name,
    email: c.email,
    customerSince: iso(c.created_at),
    orders: {
      count: totals.count,
      totalSpentCents: totals.total,
      recent: orders.map((o) => ({
        number: o.number,
        createdAt: iso(o.created_at),
        products: o.products ?? "",
        totalCents: o.total_cents,
        refundedCents: o.refunded_cents,
      })),
      truncated: totals.count > orders.length,
    },
    subscriptions: subscriptions.map((s) => ({
      id: s.id,
      product: s.product,
      status: s.status,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      currentPeriodEnd: s.current_period_end,
      priceCents: s.price_cents,
    })),
    licenses: licenses.map((l) => ({
      id: l.id,
      key: l.key,
      product: l.product,
      orderNumber: l.order_number,
      status: l.status,
      seats: l.seats,
      seatsUsed: l.seats_used,
    })),
    /** Credits have no redemptions in v1, so the balance is the sum of credits issued. */
    creditBalanceCents: credits.reduce((sum, cr) => sum + cr.amount_cents, 0),
    credits: credits
      .slice(0, 5)
      .map((cr) => ({ amountCents: cr.amount_cents, reason: cr.reason, createdAt: iso(cr.created_at) })),
    notes: notes.map((n) => ({
      author: n.author,
      body: n.body,
      orderNumber: n.order_number,
      createdAt: iso(n.created_at),
    })),
    supportMessages: messages.map((m) => ({
      id: m.id,
      subject: m.subject,
      body: m.body,
      receivedAt: iso(m.received_at),
      status: m.status,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Orders

/** The order row for a number (1042) or uuid, in this store. */
export async function resolveOrder(db: Database, storeId: string, ref: OrderRef) {
  let q = db.selectFrom("orders").selectAll().where("store_id", "=", storeId);
  if (typeof ref === "number") {
    if (!Number.isSafeInteger(ref)) throw notFound("order");
    q = q.where("number", "=", ref);
  } else {
    if (!isUuid(ref)) throw notFound("order");
    q = q.where("id", "=", ref);
  }
  const order = await q.executeTakeFirst();
  if (!order) throw notFound("order");
  return order;
}

/** Payments on one order with what has been refunded and what is still refundable. */
export async function orderPayments(db: Database, storeId: string, orderId: string) {
  const rows = await db
    .selectFrom("payments")
    .select([
      "id",
      "amount_cents",
      "method",
      "processor_ref",
      "captured_at",
      sql<number>`(select coalesce(sum(r.amount_cents), 0)::bigint from refunds r where r.payment_id = payments.id and r.store_id = payments.store_id)`.as(
        "refunded_cents",
      ),
    ])
    .where("store_id", "=", storeId)
    .where("order_id", "=", orderId)
    .orderBy("captured_at")
    .execute();
  return rows;
}

export async function getOrder(ctx: StoreCtx, ref: OrderRef) {
  const { db, storeId, now } = ctx;
  const order = await resolveOrder(db, storeId, ref);
  const [customer, items, payments, refunds, licenses, subscriptions, notes] = await Promise.all([
    db
      .selectFrom("customers")
      .select(["id", "name", "email"])
      .where("store_id", "=", storeId)
      .where("id", "=", order.customer_id)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("order_items")
      .innerJoin("products", "products.id", "order_items.product_id")
      .select([
        "products.name",
        "products.sku",
        "products.kind",
        "order_items.quantity",
        "order_items.seats",
        "order_items.unit_price_cents",
      ])
      .where("order_items.store_id", "=", storeId)
      .where("order_items.order_id", "=", order.id)
      .execute(),
    orderPayments(db, storeId, order.id),
    db
      .selectFrom("refunds")
      .innerJoin("payments", "payments.id", "refunds.payment_id")
      .select(["refunds.id", "refunds.payment_id", "refunds.amount_cents", "refunds.reason", "refunds.created_at"])
      .where("refunds.store_id", "=", storeId)
      .where("payments.order_id", "=", order.id)
      .orderBy("refunds.created_at")
      .execute(),
    db
      .selectFrom("licenses")
      .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
      .innerJoin("products", "products.id", "order_items.product_id")
      .select([
        "licenses.id",
        "licenses.key",
        "products.name as product",
        "licenses.status",
        "licenses.seats",
        seatsUsedSql.as("seats_used"),
      ])
      .where("licenses.store_id", "=", storeId)
      .where("order_items.order_id", "=", order.id)
      .execute(),
    db
      .selectFrom("subscriptions")
      .innerJoin("products", "products.id", "subscriptions.product_id")
      .select([
        "subscriptions.id",
        "products.name as product",
        "subscriptions.status",
        "subscriptions.cancel_at_period_end",
        "subscriptions.current_period_end",
      ])
      .where("subscriptions.store_id", "=", storeId)
      .where("subscriptions.order_id", "=", order.id)
      .execute(),
    db
      .selectFrom("notes")
      .select(["author", "body", "created_at"])
      .where("store_id", "=", storeId)
      .where("order_id", "=", order.id)
      .orderBy("created_at", "desc")
      .limit(10)
      .execute(),
  ]);
  const dupIds = new Set(duplicatePaymentIds(payments));
  const refundedTotal = payments.reduce((s, p) => s + p.refunded_cents, 0);
  const paidTotal = payments.reduce((s, p) => s + p.amount_cents, 0);
  return {
    id: order.id,
    number: order.number,
    createdAt: iso(order.created_at),
    ...orderAge(order.created_at, now),
    currency: order.currency,
    totalCents: order.total_cents,
    /** Written by the customer at checkout (D6). */
    customerNote: order.note,
    customer,
    items: items.map((i) => ({
      product: i.name,
      sku: i.sku,
      kind: i.kind,
      quantity: i.quantity,
      seats: i.seats,
      unitPriceCents: i.unit_price_cents,
      lineTotalCents: i.unit_price_cents * i.quantity,
    })),
    payments: payments.map((p) => ({
      id: p.id,
      amountCents: p.amount_cents,
      method: p.method,
      capturedAt: iso(p.captured_at),
      refundedCents: p.refunded_cents,
      refundableCents: p.amount_cents - p.refunded_cents,
      duplicateOfEarlierPayment: dupIds.has(p.id),
    })),
    paidTotalCents: paidTotal,
    refundedTotalCents: refundedTotal,
    refundableTotalCents: paidTotal - refundedTotal,
    duplicateCharge: dupIds.size > 0,
    /** Charged twice, and the extra has since been refunded: nothing is held above the total. */
    duplicateChargeRefunded: duplicateChargeState(payments, order.total_cents, refundedTotal).state === "refunded",
    refunds: refunds.map((r) => ({
      id: r.id,
      paymentId: r.payment_id,
      amountCents: r.amount_cents,
      reason: r.reason,
      createdAt: iso(r.created_at),
    })),
    licenses: licenses.map((l) => ({
      id: l.id,
      key: l.key,
      product: l.product,
      status: l.status,
      seats: l.seats,
      seatsUsed: l.seats_used,
    })),
    subscriptions: subscriptions.map((s) => ({
      id: s.id,
      product: s.product,
      status: s.status,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      currentPeriodEnd: s.current_period_end,
    })),
    staffNotes: notes.map((n) => ({ author: n.author, body: n.body, createdAt: iso(n.created_at) })),
  };
}

export interface ListOrdersFilter {
  customerId?: string | null;
  /** ISO dates (inclusive, UTC). */
  from?: string | null;
  to?: string | null;
  limit?: number | null;
}

export async function listOrders(ctx: StoreCtx, filter: ListOrdersFilter = {}) {
  const { db, storeId, now } = ctx;
  const n = clampLimit(filter.limit, 20, 50);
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
      refundedForOrderSql.as("refunded_cents"),
      productsForOrderSql.as("products"),
    ])
    .where("orders.store_id", "=", storeId);
  if (filter.customerId) {
    await customerRow(db, storeId, filter.customerId); // not_found for another store's customer (D13)
    q = q.where("orders.customer_id", "=", filter.customerId);
  }
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (filter.from) {
    if (!day.test(filter.from)) throw new StoreError("invalid", "from must be an ISO date like 2026-11-01");
    q = q.where("orders.created_at", ">=", new Date(`${filter.from}T00:00:00Z`));
  }
  if (filter.to) {
    if (!day.test(filter.to)) throw new StoreError("invalid", "to must be an ISO date like 2026-11-30");
    q = q.where("orders.created_at", "<", new Date(Date.parse(`${filter.to}T00:00:00Z`) + 86_400_000));
  }
  const rows = await q
    .orderBy("orders.created_at", "desc")
    .limit(n + 1)
    .execute();
  return {
    items: rows.slice(0, n).map((r) => ({
      id: r.id,
      number: r.number,
      createdAt: iso(r.created_at),
      daysSinceOrder: orderAge(r.created_at, now).daysSinceOrder,
      customerId: r.customer_id,
      customerName: r.customer_name,
      products: r.products ?? "",
      totalCents: r.total_cents,
      refundedCents: r.refunded_cents,
    })),
    truncated: rows.length > n,
  };
}

// ---------------------------------------------------------------------------------------------
// Subscriptions and licenses

export async function getSubscription(ctx: StoreCtx, subscriptionId: string) {
  const { db, storeId, now } = ctx;
  requireUuid(subscriptionId, "subscription");
  const s = await db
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
    .where("subscriptions.store_id", "=", storeId)
    .where("subscriptions.id", "=", subscriptionId)
    .executeTakeFirst();
  if (!s) throw notFound("subscription");
  const p = proration(s.price_cents, s.current_period_start, s.current_period_end, now);
  return {
    id: s.id,
    product: s.product,
    customer: { id: s.customer_id, name: s.customer_name, email: s.customer_email },
    orderNumber: s.order_number,
    status: s.status,
    cancelAtPeriodEnd: s.cancel_at_period_end,
    priceCents: s.price_cents,
    billing: "yearly",
    currentPeriodStart: s.current_period_start,
    currentPeriodEnd: s.current_period_end,
    canceledAt: iso(s.canceled_at),
    daysRemaining: s.status === "active" ? p.daysRemaining : 0,
    proratedRefundIfCanceledNowCents: s.status === "active" ? p.refundCents : 0,
  };
}

export async function getLicense(ctx: StoreCtx, ref: { id?: string | null; key?: string | null }) {
  const { db, storeId } = ctx;
  let q = db
    .selectFrom("licenses")
    .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
    .innerJoin("products", "products.id", "order_items.product_id")
    .innerJoin("orders", "orders.id", "order_items.order_id")
    .innerJoin("customers", "customers.id", "licenses.customer_id")
    .select([
      "licenses.id",
      "licenses.key",
      "licenses.status",
      "licenses.seats",
      "licenses.revoked_at",
      "products.name as product",
      "orders.number as order_number",
      "customers.id as customer_id",
      "customers.name as customer_name",
      "customers.email as customer_email",
    ])
    .where("licenses.store_id", "=", storeId);
  if (ref.id) {
    requireUuid(ref.id, "license");
    q = q.where("licenses.id", "=", ref.id);
  } else if (ref.key) {
    q = q.where("licenses.key", "=", ref.key.trim().toUpperCase());
  } else {
    throw new StoreError("invalid", "give a license id or a license key");
  }
  const l = await q.executeTakeFirst();
  if (!l) throw notFound("license");
  const acts = await db
    .selectFrom("activations")
    .select(["id", "machine", "activated_at", "deactivated_at"])
    .where("store_id", "=", storeId)
    .where("license_id", "=", l.id)
    .orderBy("activated_at")
    .execute();
  const active = acts.filter((a) => !a.deactivated_at);
  return {
    id: l.id,
    key: l.key,
    product: l.product,
    orderNumber: l.order_number,
    customer: { id: l.customer_id, name: l.customer_name, email: l.customer_email },
    status: l.status,
    revokedAt: iso(l.revoked_at),
    seats: l.seats,
    seatsUsed: active.length,
    seatsFree: Math.max(l.seats - active.length, 0),
    activeActivations: active
      .slice(0, 20)
      .map((a) => ({ id: a.id, machine: a.machine, activatedAt: iso(a.activated_at) })),
    activeActivationsTruncated: active.length > 20,
    deactivatedCount: acts.length - active.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Support messages

export async function listSupportMessages(ctx: StoreCtx, customerId: string | null, limit?: number | null) {
  const { db, storeId } = ctx;
  const n = clampLimit(limit, 10, 20);
  let q = db
    .selectFrom("support_messages")
    .innerJoin("customers", "customers.id", "support_messages.customer_id")
    .select([
      "support_messages.id",
      "support_messages.subject",
      "support_messages.body",
      "support_messages.received_at",
      "support_messages.status",
      "support_messages.answered_at",
      "customers.id as customer_id",
      "customers.name as customer_name",
      "customers.email as customer_email",
    ])
    .where("support_messages.store_id", "=", storeId);
  if (customerId) {
    await customerRow(db, storeId, customerId); // not_found for another store's customer (D13)
    q = q.where("support_messages.customer_id", "=", customerId);
  }
  const rows = await q
    .orderBy("support_messages.received_at", "desc")
    .limit(n + 1)
    .execute();
  return {
    items: rows.slice(0, n).map((m) => ({
      id: m.id,
      customer: { id: m.customer_id, name: m.customer_name, email: m.customer_email },
      subject: m.subject,
      body: m.body,
      receivedAt: iso(m.received_at),
      // D16
      status: m.status,
      answeredAt: iso(m.answered_at),
    })),
    truncated: rows.length > n,
  };
}
