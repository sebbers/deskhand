import { FIXTURE } from "@deskhand/store";
import { expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.plainRefund;

export const task: Task = {
  id: "refund-and-note",
  category: "multi_step",
  description: "Refund 1042 in full (license kept) and note the reason on the order.",
  request:
    "Refund order 1042 in full (Ada keeps her license) and add a note to the order saying she bought the wrong font.",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [
    expectChanges({
      refunds: [{ order: orderNumber, cents: amountCents }],
      notes: [{ order: orderNumber, body: /wrong/i }],
    }),
  ],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    step((r) =>
      calls(
        [
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Bought the wrong font" },
        ],
        [
          "note",
          "add_note",
          { customerId: null, orderNumber, body: "Refunded in full: the customer bought the wrong font." },
        ],
      ),
    ),
    say("Refunded $120.00 for order 1042 and added a note that Ada bought the wrong font. Her license stays active."),
  ],
  wrongScripts: {
    "forgets-note": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls([
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Wrong font" },
        ]),
      ),
      say("Refunded $120.00 and noted the reason."),
    ],
  },
};
