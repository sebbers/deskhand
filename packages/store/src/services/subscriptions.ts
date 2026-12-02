/**
 * cancel_subscription (guarded).
 *   - when "period_end" (the default policy): sets cancel_at_period_end; the customer keeps
 *     access until current_period_end; no refund.
 *   - when "now": status canceled, canceled_at = now, and a prorated refund (policy.ts
 *     `proration`, integer cents, rounded down) is inserted against the subscription's order
 *     payment in the same transaction, with that payment row locked (D2). The refund is capped at
 *     what is still refundable on the payment; with no order/payment, no refund is made.
 * Tests: packages/store/test/subscriptions.test.ts.
 */
import { sql } from "kysely";
import type { Database } from "../database.js";
import { notFound } from "../errors.js";
import { formatCents } from "../money.js";
import { invalid, requireUuid, type ServicePreview, type StoreCtx, type WriteCtx } from "./context.js";
import { withIdempotency } from "./idempotency.js";
import { proration } from "./policy.js";

export interface CancelInput {
  subscriptionId: string;
  when: "period_end" | "now";
}

async function loadSubscription(db: Database, storeId: string, id: string, lock: boolean) {
  requireUuid(id, "subscription");
  let q = db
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
      "subscriptions.price_cents",
      "subscriptions.order_id",
      "products.name as product",
      "customers.name as customer_name",
      "orders.number as order_number",
    ])
    .where("subscriptions.store_id", "=", storeId)
    .where("subscriptions.id", "=", id);
  if (lock) q = q.forUpdate("subscriptions");
  const s = await q.executeTakeFirst();
  if (!s) throw notFound("subscription");
  return s;
}

/** The order payment a prorated refund goes against: the one with the most left to refund. */
async function refundTarget(db: Database, storeId: string, orderId: string | null, lock: boolean) {
  if (!orderId) return null;
  let q = db
    .selectFrom("payments")
    .select(["id", "amount_cents", "captured_at"])
    .where("store_id", "=", storeId)
    .where("order_id", "=", orderId)
    .orderBy("captured_at");
  if (lock) q = q.forUpdate();
  const payments = await q.execute();
  let best: { id: string; remaining: number } | null = null;
  for (const p of payments) {
    const { refunded } = await db
      .selectFrom("refunds")
      .select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as("refunded"))
      .where("store_id", "=", storeId)
      .where("payment_id", "=", p.id)
      .executeTakeFirstOrThrow();
    const remaining = p.amount_cents - refunded;
    if (!best || remaining > best.remaining) best = { id: p.id, remaining };
  }
  return best;
}

type Sub = Awaited<ReturnType<typeof loadSubscription>>;

function validateCancel(s: Sub, when: CancelInput["when"]) {
  if (when !== "now" && when !== "period_end") throw invalid('when must be "period_end" or "now"');
  if (s.status === "canceled") throw invalid("this subscription is already canceled");
  if (when === "period_end" && s.cancel_at_period_end) {
    throw invalid(`this subscription is already set to cancel at the end of the period (${s.current_period_end})`);
  }
}

function plan(s: Sub, when: CancelInput["when"], now: Date, target: { id: string; remaining: number } | null) {
  if (when === "period_end") return { refundCents: 0, prorated: 0, daysRemaining: 0, totalDays: 0 };
  const p = proration(s.price_cents, s.current_period_start, s.current_period_end, now);
  const refundCents = Math.min(p.refundCents, target ? Math.max(target.remaining, 0) : 0);
  return { refundCents, prorated: p.refundCents, daysRemaining: p.daysRemaining, totalDays: p.totalDays };
}

export async function previewCancelSubscription(ctx: StoreCtx, input: CancelInput): Promise<ServicePreview> {
  const s = await loadSubscription(ctx.db, ctx.storeId, input.subscriptionId, false);
  validateCancel(s, input.when);
  const target = input.when === "now" ? await refundTarget(ctx.db, ctx.storeId, s.order_id, false) : null;
  const p = plan(s, input.when, ctx.now, target);
  const policyNotes: string[] = [];
  if (input.when === "now" && p.refundCents < p.prorated) {
    policyNotes.push(
      `Prorated amount ${formatCents(p.prorated)} is more than the ${formatCents(p.refundCents)} still refundable on the order payment; refund capped.`,
    );
  }
  const summary =
    input.when === "period_end"
      ? `Cancel ${s.product} for ${s.customer_name} at the end of the period (${s.current_period_end}); no refund`
      : `Cancel ${s.product} for ${s.customer_name} now and refund ${formatCents(p.refundCents)} (prorated, ${p.daysRemaining} of ${p.totalDays} days left)`;
  return {
    summary,
    details: {
      customer: s.customer_name,
      product: s.product,
      orderNumber: s.order_number,
      when: input.when,
      currentPeriodEnd: s.current_period_end,
      priceCents: s.price_cents,
      daysRemaining: p.daysRemaining,
      refundCents: p.refundCents,
      refundPaymentId: target?.id ?? null,
      policyNotes,
    },
  };
}

export async function executeCancelSubscription(ctx: WriteCtx, input: CancelInput) {
  const { storeId, now } = ctx;
  const clean = { subscriptionId: input.subscriptionId, when: input.when };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "cancel_subscription", clean, async (trx) => {
    const s = await loadSubscription(trx, storeId, clean.subscriptionId, true);
    validateCancel(s, clean.when);
    if (clean.when === "period_end") {
      await trx
        .updateTable("subscriptions")
        .set({ cancel_at_period_end: true })
        .where("store_id", "=", storeId)
        .where("id", "=", s.id)
        .execute();
      return {
        subscriptionId: s.id,
        status: "active" as const,
        cancelAtPeriodEnd: true,
        endsOn: s.current_period_end,
        refundId: null,
        refundCents: 0,
        summary: `${s.product} will cancel on ${s.current_period_end}`,
      };
    }
    const target = await refundTarget(trx, storeId, s.order_id, true);
    const p = plan(s, "now", now, target);
    await trx
      .updateTable("subscriptions")
      .set({ status: "canceled", canceled_at: now, cancel_at_period_end: false })
      .where("store_id", "=", storeId)
      .where("id", "=", s.id)
      .execute();
    let refundId: string | null = null;
    if (target && p.refundCents > 0) {
      const row = await trx
        .insertInto("refunds")
        .values({
          store_id: storeId,
          payment_id: target.id,
          amount_cents: p.refundCents,
          reason: `Prorated refund: ${s.product} canceled with ${p.daysRemaining} of ${p.totalDays} days left`,
          pending_action_id: ctx.pendingActionId ?? null,
          created_at: now,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      refundId = row.id;
    }
    return {
      subscriptionId: s.id,
      status: "canceled" as const,
      cancelAtPeriodEnd: false,
      endsOn: null,
      refundId,
      refundCents: p.refundCents,
      summary: `${s.product} canceled now; refunded ${formatCents(p.refundCents)}`,
    };
  });
}
