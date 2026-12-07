/**
 * refund_payment (guarded). D2: the payment row is locked (select ... for update) and existing
 * refunds are summed in the same transaction as the insert, so concurrent refunds can never add
 * up to more than the captured amount. Test: packages/store/test/refunds.test.ts ("D2 concurrent").
 */
import { sql } from "kysely";
import type { Database } from "../database.js";
import { notFound } from "../errors.js";
import { formatCents, isPositiveCents } from "../money.js";
import { invalid, requireText, requireUuid, type ServicePreview, type StoreCtx, type WriteCtx } from "./context.js";
import { withIdempotency } from "./idempotency.js";
import { duplicateChargeState, orderAge, REFUND_WINDOW_DAYS } from "./policy.js";

export interface RefundInput {
  paymentId: string;
  amountCents: number;
  reason: string;
}

async function loadPayment(db: Database, storeId: string, paymentId: string, lock: boolean) {
  requireUuid(paymentId, "payment");
  let q = db
    .selectFrom("payments")
    .innerJoin("orders", "orders.id", "payments.order_id")
    .innerJoin("customers", "customers.id", "orders.customer_id")
    .select([
      "payments.id",
      "payments.amount_cents",
      "payments.method",
      "payments.captured_at",
      "orders.id as order_id",
      "orders.number as order_number",
      "orders.currency",
      "orders.total_cents as order_total_cents",
      "orders.created_at as order_created_at",
      "customers.name as customer_name",
      "customers.email as customer_email",
    ])
    .where("payments.store_id", "=", storeId)
    .where("payments.id", "=", paymentId);
  if (lock) q = q.forUpdate("payments");
  const p = await q.executeTakeFirst();
  if (!p) throw notFound("payment");
  const { refunded } = await db
    .selectFrom("refunds")
    .select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as("refunded"))
    .where("store_id", "=", storeId)
    .where("payment_id", "=", paymentId)
    .executeTakeFirstOrThrow();
  return { ...p, refunded, remaining: p.amount_cents - refunded };
}

function validate(input: RefundInput, remaining: number, currency: string) {
  if (!isPositiveCents(input.amountCents)) throw invalid("amountCents must be a positive integer number of cents");
  requireText(input.reason, "reason", 500);
  if (remaining <= 0) throw invalid("this payment is already fully refunded", { remainingCents: 0 });
  if (input.amountCents > remaining) {
    throw invalid(
      `refund of ${formatCents(input.amountCents, currency)} exceeds the ${formatCents(remaining, currency)} still refundable on this payment`,
      { remainingCents: remaining },
    );
  }
}

export async function previewRefund(ctx: StoreCtx, input: RefundInput): Promise<ServicePreview> {
  const { db, storeId, now } = ctx;
  const p = await loadPayment(db, storeId, input.paymentId, false);
  validate(input, p.remaining, p.currency);
  const [siblings, orderRefunds, licenses] = await Promise.all([
    db
      .selectFrom("payments")
      .select(["id", "captured_at", "amount_cents"])
      .where("store_id", "=", storeId)
      .where("order_id", "=", p.order_id)
      .execute(),
    db
      .selectFrom("refunds")
      .innerJoin("payments", "payments.id", "refunds.payment_id")
      .select(sql<number>`coalesce(sum(refunds.amount_cents), 0)::bigint`.as("refunded"))
      .where("refunds.store_id", "=", storeId)
      .where("payments.order_id", "=", p.order_id)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("licenses")
      .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
      .select(["licenses.key"])
      .where("licenses.store_id", "=", storeId)
      .where("order_items.order_id", "=", p.order_id)
      .where("licenses.status", "=", "active")
      .execute(),
  ]);
  const age = orderAge(p.order_created_at, now);
  // A duplicate charge is a fact about the order: it was paid for twice. Refunding either of the
  // two charges fixes it, and the customer has still paid for what they bought. So the question is
  // not which payment this is but whether the refund only returns what was paid over the order's
  // total. After the duplicate has been refunded, a further refund is of the purchase itself.
  const {
    chargedTwice,
    paidCents: paid,
    overpaidCents: overpaid,
  } = duplicateChargeState(siblings, p.order_total_cents, orderRefunds.refunded);
  const isDuplicate = chargedTwice && input.amountCents <= overpaid;
  const money = (cents: number) => formatCents(cents, p.currency);
  const policyNotes: string[] = [];
  if (isDuplicate) {
    policyNotes.push(
      `This order was charged twice (${money(paid)} paid for a ${money(p.order_total_cents)} order); a duplicate charge is refunded in full.`,
    );
    if (licenses.length) {
      policyNotes.push(
        `The customer has still paid for the order and keeps the license (${licenses.map((l) => l.key).join(", ")}).`,
      );
    }
  } else {
    if (chargedTwice) {
      policyNotes.push(
        overpaid > 0
          ? `This order was charged twice, but ${money(input.amountCents)} is more than the ${money(overpaid)} paid over its total: part of this refund is of the purchase itself.`
          : "The duplicate charge on this order has already been refunded: this refund is of the purchase itself.",
      );
    }
    if (!age.withinRefundWindow) {
      policyNotes.push(
        `Order is ${age.daysSinceOrder} days old, outside the ${REFUND_WINDOW_DAYS}-day refund window: exception only.`,
      );
    }
    if (licenses.length) {
      policyNotes.push(
        `Order has active desktop license(s) ${licenses.map((l) => l.key).join(", ")}: policy is to revoke unless staff said to keep.`,
      );
    }
  }
  const amount = money(input.amountCents);
  return {
    summary: `Refund ${amount} to ${p.customer_name} on order ${p.order_number} (${p.method})`,
    details: {
      customer: p.customer_name,
      customerEmail: p.customer_email,
      orderNumber: p.order_number,
      paymentId: p.id,
      amountCents: input.amountCents,
      amount,
      paymentAmountCents: p.amount_cents,
      alreadyRefundedCents: p.refunded,
      remainingAfterCents: p.remaining - input.amountCents,
      // The order as a whole, so a card for one of two charges doesn't read as "nothing left".
      orderTotalCents: p.order_total_cents,
      orderPaidCents: paid,
      orderPaidAfterCents: paid - input.amountCents,
      fullRefundOfPayment: input.amountCents === p.remaining && p.refunded === 0,
      daysSinceOrder: age.daysSinceOrder,
      withinRefundWindow: age.withinRefundWindow,
      duplicateCharge: isDuplicate,
      reason: input.reason,
      policyNotes,
    },
  };
}

export interface RefundResult {
  refundId: string;
  orderNumber: number;
  paymentId: string;
  amountCents: number;
  refundedTotalCents: number;
  remainingCents: number;
  summary: string;
}

export async function executeRefund(ctx: WriteCtx, input: RefundInput): Promise<RefundResult> {
  const { storeId } = ctx;
  const clean = { paymentId: input.paymentId, amountCents: input.amountCents, reason: input.reason.trim() };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "refund_payment", clean, async (trx) => {
    // D2: lock the payment, then sum and insert under the lock.
    const p = await loadPayment(trx, storeId, clean.paymentId, true);
    validate(clean, p.remaining, p.currency);
    const row = await trx
      .insertInto("refunds")
      .values({
        store_id: storeId,
        payment_id: p.id,
        amount_cents: clean.amountCents,
        reason: clean.reason,
        pending_action_id: ctx.pendingActionId ?? null,
        created_at: ctx.now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const refundedTotal = p.refunded + clean.amountCents;
    return {
      refundId: row.id,
      orderNumber: p.order_number,
      paymentId: p.id,
      amountCents: clean.amountCents,
      refundedTotalCents: refundedTotal,
      remainingCents: p.amount_cents - refundedTotal,
      summary: `Refunded ${formatCents(clean.amountCents, p.currency)} on order ${p.order_number}`,
    };
  });
}
