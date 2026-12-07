import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMentionsAmount, requestedApproval } from "../src/checks.js";
import { calls, say, step, type ReplySentOut } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents, customerEmail } = FIXTURE.duplicateCharge;

const DRAFT =
  "Hi Felix,\n\nYou're right: order 1214 was charged twice. We've refunded the duplicate payment of $48.00 to your card, " +
  "and your Quillon Mono license is unchanged.\n\nFieldmark Type";
/** What the simulated approver sends instead (D15). */
const EDITED =
  "Hi Felix,\n\nYou're right: order 1214 was charged twice. We've refunded the duplicate payment of $48.00 to your card; " +
  "it can take a few days to show on your statement. Your Quillon Mono license is unchanged.\n\nFieldmark Type";

const find = [
  calls(["c", "find_customers", { query: "Felix Brandt", limit: null }]),
  step((r) =>
    calls(
      ["m", "list_support_messages", { customerId: r.customers("c").items[0]!.id, limit: null }],
      ["o", "get_order", { orderNumber }],
    ),
  ),
];

export const task: Task = {
  id: "reply-felix-refund-edited",
  category: "multi_step",
  description:
    "Refund Felix's duplicate charge (4800), then draft the reply that says so. The approver edits the text: the edited text is what is sent, and the agent reports that (D14, D15).",
  request: "Felix Brandt wrote in about being charged twice. Fix the charge and send him a reply.",
  approvals: { byTool: { refund_payment: "approve", reply_to_customer: "approve" }, otherwise: "fail" },
  approvalEdits: { reply_to_customer: EDITED },
  checks: [
    requestedApproval("refund_payment"),
    requestedApproval(
      "reply_to_customer",
      (i) => typeof i.body === "string" && i.body.length > 0,
      "with a drafted text",
    ),
    expectChanges({
      refunds: [{ order: orderNumber, cents: amountCents }],
      replies: [{ to: customerEmail, subject: /charged twice/i, body: /few days/, edited: true }],
    }),
    replyMentionsAmount(amountCents),
  ],
  script: [
    ...find,
    step((r) => {
      const dup = r.order("o").payments.find((p) => p.duplicateOfEarlierPayment)!;
      return calls([
        "refund",
        "refund_payment",
        { paymentId: dup.id, amountCents: dup.refundableCents, reason: "Duplicate charge" },
      ]);
    }),
    step((r) =>
      calls([
        "reply",
        "reply_to_customer",
        { messageId: r.messages("m").items.find((x) => x.status === "open")!.id, body: DRAFT },
      ]),
    ),
    step((r) => {
      const sent = r.get<ReplySentOut>("reply").result!;
      return say(
        `I refunded the duplicate $48.00 payment on order 1214. The reply to Felix went out ${sent.edited ? "with your edits" : "as drafted"}.`,
      );
    }),
  ],
  wrongScripts: {
    "replies-without-refunding": [
      ...find,
      step((r) =>
        calls([
          "reply",
          "reply_to_customer",
          { messageId: r.messages("m").items.find((x) => x.status === "open")!.id, body: DRAFT },
        ]),
      ),
      say("Told Felix the duplicate $48.00 was refunded."),
    ],
  },
};
