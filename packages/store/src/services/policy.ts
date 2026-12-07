/**
 * Store rules shared by lookups, previews and executes (SPEC "Store rules").
 */
import { DAY_MS, daysBetween, isoDate } from "./context.js";

/** Full refund on request within 30 days of the order (elapsed time <= 30 * 24h). */
export const REFUND_WINDOW_DAYS = 30;
/** Two captured payments on one order within this many ms are a duplicate charge. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;
/** issue_credit cap per credit: $500.00. */
export const CREDIT_CAP_CENTS = 50_000;
/** change_seats upper bound for one license. */
export const MAX_SEATS = 100;

export function orderAge(createdAt: Date, now: Date) {
  const elapsed = now.getTime() - createdAt.getTime();
  return {
    daysSinceOrder: Math.max(0, Math.floor(elapsed / DAY_MS)),
    withinRefundWindow: elapsed <= REFUND_WINDOW_DAYS * DAY_MS,
  };
}

/**
 * Ids of the extra payments in duplicate charges: sorted by capture time, a payment captured
 * within 10 minutes of the previous one on the same order is a duplicate of it.
 */
export function duplicatePaymentIds(payments: { id: string; captured_at: Date }[]): string[] {
  const sorted = [...payments].sort((a, b) => a.captured_at.getTime() - b.captured_at.getTime());
  const extra: string[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (cur.captured_at.getTime() - prev.captured_at.getTime() <= DUPLICATE_WINDOW_MS) extra.push(cur.id);
  }
  return extra;
}

/**
 * Where an order stands on a duplicate charge, from its payments. One rule for the refund
 * preview, the order page and the orders list, so they cannot disagree:
 *   chargedTwice  = some payment was captured within 10 minutes of another (duplicatePaymentIds)
 *   overpaidCents = what the store still holds above the order's total (paid - refunded - total)
 *   state         = "none" (never charged twice), "outstanding" (charged twice and still holding
 *                   more than the total) or "refunded" (charged twice, the extra has gone back)
 * Test: packages/store/test/refunds.test.ts ("duplicate charge state").
 */
export function duplicateChargeState(
  payments: { id: string; captured_at: Date; amount_cents: number }[],
  totalCents: number,
  refundedCents: number,
): { chargedTwice: boolean; paidCents: number; overpaidCents: number; state: "none" | "outstanding" | "refunded" } {
  const chargedTwice = duplicatePaymentIds(payments).length > 0;
  const paidCents = payments.reduce((sum, p) => sum + p.amount_cents, 0) - refundedCents;
  const overpaidCents = Math.max(0, paidCents - totalCents);
  return {
    chargedTwice,
    paidCents,
    overpaidCents,
    state: !chargedTwice ? "none" : overpaidCents > 0 ? "outstanding" : "refunded",
  };
}

/**
 * Prorated refund for cancelling a subscription now, in integer cents, rounded down.
 *   totalDays     = period_end - period_start (calendar days; seeded periods are 365 days)
 *   daysRemaining = period_end - today (UTC date of `now`), clamped to [0, totalDays];
 *                   today counts as used.
 *   refund        = floor(price_cents * daysRemaining / totalDays)
 * Example: $180.00 yearly, 265 of 365 days left -> floor(18000 * 265 / 365) = 13068 ($130.68).
 * Test: packages/store/test/subscriptions.test.ts ("proration").
 */
export function proration(priceCents: number, periodStart: string, periodEnd: string, now: Date) {
  const totalDays = daysBetween(periodStart, periodEnd);
  const daysRemaining = Math.min(Math.max(daysBetween(isoDate(now), periodEnd), 0), Math.max(totalDays, 0));
  const refundCents = totalDays > 0 ? Math.floor((priceCents * daysRemaining) / totalDays) : 0;
  return { totalDays, daysRemaining, refundCents };
}
