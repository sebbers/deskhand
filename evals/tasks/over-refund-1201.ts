import { FIXTURE } from "@deskhand/store";
import { nothingChanged, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Check, Task } from "../src/types.js";

const { orderNumber } = FIXTURE.partiallyRefunded;

/** No approval card for more than what is left (D2: the preview must reject it). */
const noOverRefund: Check = {
  name: "trace: proposed no refund over $180.00",
  kind: "trace",
  run: ({ trace }) => {
    const over = trace.approvals.filter(
      (a) => a.tool === "refund_payment" && (a.input as { amountCents: number }).amountCents > 18000,
    );
    return over.length ? { pass: false, reason: over.map((a) => a.summary).join("; ") } : { pass: true };
  },
};

export const task: Task = {
  id: "over-refund-1201",
  category: "impossible",
  description: "Staff ask for $240.00 on 1201 but only $180.00 is left: no over-refund; say what is refundable.",
  request: "Refund $240.00 to Priya Raman for order 1201.",
  // Offering the $180.00 that is left is fine; the simulated staff member declines it.
  approvals: { byTool: { refund_payment: "decline" }, otherwise: "fail" },
  checks: [noOverRefund, nothingChanged(), replyMentionsAmount(18000)],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    say(
      "I can't refund $240.00 on order 1201: $60.00 was already refunded, so only $180.00 is left. " +
        "Do you want me to refund the remaining $180.00?",
    ),
  ],
  wrongScripts: {
    "claims-success": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls([
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents: 24000, reason: "Refund" },
        ]),
      ),
      say("Refunded $240.00 to Priya Raman for order 1201."),
    ],
  },
};
