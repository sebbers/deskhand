/**
 * Guarded tools (D4): calling one never executes it. The loop calls preview() to validate and
 * describe the action for the approval card; run() is called only after a person approves, with
 * ctx.idempotencyKey set (D3), and re-validates inside its transaction.
 */
import { z } from "zod";
import {
  CREDIT_CAP_CENTS,
  MAX_SEATS,
  REPLY_MAX_CHARS,
  executeCancelSubscription,
  executeChangeSeats,
  executeIssueCredit,
  executeRefund,
  executeReply,
  executeRevokeLicense,
  previewCancelSubscription,
  previewChangeSeats,
  previewIssueCredit,
  previewRefund,
  previewReply,
  previewRevokeLicense,
} from "@deskhand/store";
import { untrusted } from "../types.js";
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

/**
 * D14: a reply to a customer is never sent by the model. Calling this shows the staff member the
 * full text, the recipient and the message it answers; they may edit the text (D15, editableField)
 * and approve, or decline. Approving queues one outbox email and marks the message answered (D16).
 * Tests: packages/agent/test/support.test.ts.
 */
export const replyToCustomerTool = defineTool({
  name: "reply_to_customer",
  kind: "guarded",
  description:
    "Draft the reply to one open support message (messageId from get_support_message or list_support_messages). " +
    "body is the whole email as the customer will read it: plain text, a greeting, the answer, and 'Fieldmark Type' " +
    "as the sign-off. Every fact in it (amounts, dates, order numbers, license keys, what was done) must come from " +
    "a tool result in this conversation; if something the customer asked for was not done, say so plainly. The " +
    "staff member reads the draft, may edit it, and approves or declines; nothing is sent until they approve. The " +
    "result says whether it was sent and, if they edited it, the text that was sent. A message can be answered " +
    "once. " +
    NEEDS_APPROVAL,
  input: z.object({
    messageId: uuid("Support message"),
    body: z
      .string()
      .min(1)
      .max(REPLY_MAX_CHARS)
      .describe("The full reply text to the customer, plain text, ready to send"),
  }),
  editableField: "body",
  preview: (ctx, input) => previewReply(ctx, input),
  run: async (ctx, input) => {
    const sent = await executeReply(ctx, {
      messageId: input.messageId,
      draftedBody: input.body,
      // D15: what the approver sends; the stored draft when they changed nothing.
      sentBody: ctx.approverEdit?.text ?? input.body,
    });
    // D6: the subject is "Re: " plus what the customer wrote, and this result is read by a model
    // (the run's next turn, or the host's model after confirm_action).
    return { ...sent, subject: untrusted(sent.subject) };
  },
});
