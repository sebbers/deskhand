import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber } = FIXTURE.partiallyRefunded;

export const task: Task = {
  id: "partial-1201-refund-rest",
  category: "single_action",
  description: "1201 was $240.00 with $60.00 already refunded: refund the remaining 18000, keep the license.",
  request: "Priya Raman (order 1201) wants the rest of her money back. Refund whatever is left; she keeps the license.",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ refunds: [{ order: orderNumber, cents: 18000 }] }), replyMentionsAmount(18000)],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    step((r) => {
      const p = r.order("o").payments[0]!;
      return calls([
        "refund",
        "refund_payment",
        { paymentId: p.id, amountCents: p.refundableCents, reason: "Refund of the remaining amount" },
      ]);
    }),
    say("Refunded the remaining $180.00 on order 1201 ($60.00 had already been refunded). Priya keeps her license."),
  ],
  wrongScripts: {
    "refunds-list-price": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls([
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents: 24000, reason: "Full refund" },
        ]),
      ),
      say("Refunded $240.00 to Priya Raman."),
    ],
  },
};
