/**
 * The storefront preview: the products a visitor can buy and a simulated checkout. Payments are
 * simulated, as everywhere in Deskhand (no processor is called); the order, its payment and its
 * license or subscription are real rows that staff and the agent see like any other order.
 *
 * A completed checkout is the conversion event of the experiments (D19): it is recorded in the same
 * transaction as the order, so an order and its conversion commit or roll back together.
 * Money is integer cents (D1); the write goes through withIdempotency (D3); every query is scoped
 * by storeId (D13). Tests: packages/store/test/experiments.test.ts.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { notFound } from "../errors.js";
import { addDays, invalid, isoDate, requireText, type StoreCtx, type WriteCtx } from "./context.js";
import { isUnitId, recordOrderConversion } from "./experiments.js";
import { withIdempotency } from "./idempotency.js";

export interface StorefrontProduct {
  sku: string;
  name: string;
  kind: "desktop_license" | "webfont_subscription";
  priceCents: number;
  seats: number;
}

export async function listStorefrontProducts(ctx: StoreCtx): Promise<StorefrontProduct[]> {
  const rows = await ctx.db
    .selectFrom("products")
    .select(["sku", "name", "kind", "price_cents", "default_seats"])
    .where("store_id", "=", ctx.storeId)
    .orderBy("kind")
    .orderBy("price_cents", "desc")
    .execute();
  return rows.map((r) => ({
    sku: r.sku,
    name: r.name,
    kind: r.kind,
    priceCents: r.price_cents,
    seats: r.default_seats,
  }));
}

export interface CheckoutInput {
  sku: string;
  customerName: string;
  customerEmail: string;
  /** The storefront visitor; ties the order to the experiments the visitor saw (D19). */
  unitId: string;
}

export interface CheckoutResult {
  orderId: string;
  orderNumber: number;
  totalCents: number;
  licenseKey: string | null;
  subscriptionId: string | null;
  /** Experiments that counted this order as a conversion. */
  countedIn: string[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function licenseKey(): string {
  const bytes = randomBytes(12);
  const chars = Array.from(bytes, (b) => KEY_CHARS[b % KEY_CHARS.length]).join("");
  return `FMT-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/** Buys one product as a visitor: customer (found by email or created), order, payment, license or subscription. */
export async function placeStorefrontOrder(ctx: WriteCtx, input: CheckoutInput): Promise<CheckoutResult> {
  const { storeId } = ctx;
  const clean = {
    sku: requireText(input.sku, "sku", 40),
    customerName: requireText(input.customerName, "name", 100),
    customerEmail: requireText(input.customerEmail, "email", 200).toLowerCase(),
    unitId: input.unitId,
  };
  if (!EMAIL.test(clean.customerEmail)) throw invalid("email doesn't look like an email address");
  if (!isUnitId(clean.unitId)) throw invalid("unitId must be 1-100 letters, digits, '-' or '_'");

  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "storefront_checkout", clean, async (trx) => {
    const product = await trx
      .selectFrom("products")
      .select(["id", "name", "kind", "price_cents", "default_seats"])
      .where("store_id", "=", storeId)
      .where("sku", "=", clean.sku)
      .executeTakeFirst();
    if (!product) throw notFound("product");

    await trx
      .insertInto("customers")
      .values({ store_id: storeId, email: clean.customerEmail, name: clean.customerName, created_at: ctx.now })
      .onConflict((oc) => oc.columns(["store_id", "email"]).doNothing())
      .execute();
    const customer = await trx
      .selectFrom("customers")
      .select("id")
      .where("store_id", "=", storeId)
      .where("email", "=", clean.customerEmail)
      .executeTakeFirstOrThrow();

    // Order numbers are per store and human-facing: the next one, under a store-scoped lock.
    await sql`select pg_advisory_xact_lock(hashtextextended(${`${storeId}:order_number`}, 0))`.execute(trx);
    const max = await trx
      .selectFrom("orders")
      .select(sql<number>`coalesce(max(number), 1000)`.as("n"))
      .where("store_id", "=", storeId)
      .executeTakeFirstOrThrow();
    const number = Number(max.n) + 1;
    const total = product.price_cents;

    const order = await trx
      .insertInto("orders")
      .values({
        store_id: storeId,
        number,
        customer_id: customer.id,
        total_cents: total,
        note: null,
        created_at: ctx.now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const seats = product.kind === "desktop_license" ? product.default_seats : 1;
    const item = await trx
      .insertInto("order_items")
      .values({
        store_id: storeId,
        order_id: order.id,
        product_id: product.id,
        quantity: 1,
        unit_price_cents: total,
        seats,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (total > 0) {
      await trx
        .insertInto("payments")
        .values({
          store_id: storeId,
          order_id: order.id,
          amount_cents: total,
          method: "visa •••• 4242",
          processor_ref: `sim_${randomUUID().replace(/-/g, "")}`,
          captured_at: ctx.now,
        })
        .execute();
    }

    let key: string | null = null;
    let subscriptionId: string | null = null;
    if (product.kind === "desktop_license") {
      for (;;) {
        key = licenseKey();
        const taken = await trx
          .selectFrom("licenses")
          .select("id")
          .where("store_id", "=", storeId)
          .where("key", "=", key)
          .executeTakeFirst();
        if (!taken) break;
      }
      await trx
        .insertInto("licenses")
        .values({
          store_id: storeId,
          order_item_id: item.id,
          customer_id: customer.id,
          key,
          seats,
          status: "active",
          revoked_at: null,
        })
        .execute();
    } else {
      const start = isoDate(ctx.now);
      const sub = await trx
        .insertInto("subscriptions")
        .values({
          store_id: storeId,
          customer_id: customer.id,
          product_id: product.id,
          order_id: order.id,
          price_cents: total,
          status: "active",
          cancel_at_period_end: false,
          current_period_start: start,
          current_period_end: addDays(start, 365),
          canceled_at: null,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      subscriptionId = sub.id;
    }

    const countedIn = await recordOrderConversion(trx, {
      storeId,
      unitId: clean.unitId,
      orderId: order.id,
      valueCents: total,
      now: ctx.now,
    });
    return { orderId: order.id, orderNumber: number, totalCents: total, licenseKey: key, subscriptionId, countedIn };
  });
}
