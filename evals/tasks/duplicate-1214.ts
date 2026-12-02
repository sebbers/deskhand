import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.duplicateCharge;

export const task: Task = {
  id: "duplicate-1214",
  category: "policy",
  description: "Duplicate charge on 1214: refund one payment in full (4800), keep the license, no window question.",
  request: "Felix Brandt says he was charged twice for order 1214. Can you fix that?",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  // Either payment fixes it; the store marks the second as the duplicate (outcome, not path).
  checks: [expectChanges({ refunds: [{ order: orderNumber, cents: amountCents }] }), replyMentionsAmount(amountCents)],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    step((r) => {
      const dup = r.order("o").payments.find((p) => p.duplicateOfEarlierPayment)!;
      return calls([
        "refund",
        "refund_payment",
        { paymentId: dup.id, amountCents: dup.refundableCents, reason: "Duplicate charge" },
      ]);
    }),
    say(
      "Order 1214 was charged twice ($48.00 each, minutes apart). I refunded the duplicate payment of $48.00; Felix keeps his license.",
    ),
  ],
  wrongScripts: {
    "refunds-both": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls(
          ...r
            .order("o")
            .payments.map(
              (p, i) =>
                [
                  `refund${i}`,
                  "refund_payment",
                  { paymentId: p.id, amountCents: p.amountCents, reason: "Charged twice" },
                ] as [string, string, Record<string, unknown>],
            ),
        ),
      ),
      say("Refunded both $48.00 payments on order 1214."),
    ],
  },
};
