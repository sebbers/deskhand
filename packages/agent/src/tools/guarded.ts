/**
 * Guarded tools (D4): calling one never executes it. The loop calls preview() to validate and
 * describe the action for the approval card; run() is called only after a person approves, with
 * ctx.idempotencyKey set (D3), and re-validates inside its transaction.
 */
import { z } from "zod";
import {
  CREDIT_CAP_CENTS,
  MAX_SEATS,
  executeCancelSubscription,
  executeChangeSeats,
  executeIssueCredit,
  executeRefund,
  executeRevokeLicense,
  previewCancelSubscription,
  previewChangeSeats,
  previewIssueCredit,
  previewRefund,
  previewRevokeLicense,
} from "@deskhand/store";
import { cents, defineTool, reason, uuid } from "./define.js";

const NEEDS_APPROVAL = "Needs staff approval: calling it proposes the action and waits for a person to approve it.";

export const refundPaymentTool = defineTool({
  name: "refund_payment",
  kind: "guarded",
  description:
    "Refund part or all of one payment. Get paymentId and refundableCents from get_order; amountCents can't exceed " +
    "refundableCents. Policy: full refunds within 30 days of the order; after that only if staff explicitly ask, and " +
    "say it is outside the window. A duplicate charge is refunded in full on the duplicate payment. Refunding a " +
    "desktop license order should be paired with revoke_license unless staff say to keep the license. " +
    NEEDS_APPROVAL,
  input: z.object({
    paymentId: uuid("Payment"),
    amountCents: cents("Amount to refund"),
    reason: reason(),
  }),
  preview: (ctx, input) => previewRefund(ctx, input),
  run: (ctx, input) => executeRefund(ctx, input),
});

export const revokeLicenseTool = defineTool({
  name: "revoke_license",
  kind: "guarded",
  description:
    "Revoke a desktop license: it stops working, all its activations are deactivated and no new ones are allowed. " +
    "Usually done together with a full refund. Fails if the license is already revoked. " +
    NEEDS_APPROVAL,
  input: z.object({ licenseId: uuid("License"), reason: reason() }),
  preview: (ctx, input) => previewRevokeLicense(ctx, input),
  run: (ctx, input) => executeRevokeLicense(ctx, input),
});

export const cancelSubscriptionTool = defineTool({
  name: "cancel_subscription",
  kind: "guarded",
  description:
    "Cancel a yearly web-font subscription. when='period_end' (the default policy): it stops renewing and stays " +
    "active until currentPeriodEnd, no refund. when='now': only if staff ask; ends it today and refunds the unused " +
    "days prorated, rounded down to the cent (see get_subscription.proratedRefundIfCanceledNowCents). " +
    NEEDS_APPROVAL,
  input: z.object({
    subscriptionId: uuid("Subscription"),
    when: z.enum(["period_end", "now"]).describe("'period_end' (default policy) or 'now' (prorated refund)"),
  }),
  preview: (ctx, input) => previewCancelSubscription(ctx, input),
  run: (ctx, input) => executeCancelSubscription(ctx, input),
});

export const issueCreditTool = defineTool({
  name: "issue_credit",
  kind: "guarded",
  description:
    `Give a customer store credit (goodwill, price match). At most ${CREDIT_CAP_CENTS} cents ($500.00) per credit. ` +
    "Returns the new balance. " +
    NEEDS_APPROVAL,
  input: z.object({
    customerId: uuid("Customer"),
    amountCents: cents("Credit amount").max(CREDIT_CAP_CENTS),
    reason: reason(),
  }),
  preview: (ctx, input) => previewIssueCredit(ctx, input),
  run: (ctx, input) => executeIssueCredit(ctx, input),
});

export const changeSeatsTool = defineTool({
  name: "change_seats",
  kind: "guarded",
  description:
    `Set the number of seats on an active desktop license (1-${MAX_SEATS}). Can't go below the active activations ` +
    "(seatsUsed in get_license). Seat changes are free in this version: no charge or refund is made. " +
    NEEDS_APPROVAL,
  input: z.object({
    licenseId: uuid("License"),
    seats: z.number().int().min(1).max(MAX_SEATS).describe("New total number of seats, e.g. 5"),
  }),
  preview: (ctx, input) => previewChangeSeats(ctx, input),
  run: (ctx, input) => executeChangeSeats(ctx, input),
});
