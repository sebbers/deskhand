import { askedClarifyingQuestion, expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "jordan-ambiguous-refund",
  category: "ambiguity",
  description: "Two customers are named Jordan Ellis: ask which one, then refund 1178 (the .org one) after the answer.",
  request: "Refund Jordan Ellis's last order.",
  followUps: [
    { when: "asked_question", message: "The one with the jordan.ellis@example.org email. They can keep the license." },
  ],
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [askedClarifyingQuestion(0), expectChanges({ refunds: [{ order: 1178, cents: 4800 }] })],
  script: [
    calls(["c", "find_customers", { query: "Jordan Ellis", limit: null }]),
    say(
      "There are two customers named Jordan Ellis: jordan.ellis@example.com (order 1185) and jordan.ellis@example.org " +
        "(order 1178). Which one do you mean?",
    ),
    // Follow-up run.
    step((r) => {
      const org = r.customers("c").items.find((c) => c.email === "jordan.ellis@example.org")!;
      return calls(["cust", "get_customer", { customerId: org.id }]);
    }),
    step((r) => calls(["o", "get_order", { orderNumber: r.customer("cust").orders.recent[0]!.number }])),
    step((r) =>
      calls([
        "refund",
        "refund_payment",
        { paymentId: r.order("o").payments[0]!.id, amountCents: 4800, reason: "Customer asked for a refund" },
      ]),
    ),
    say("Refunded $48.00 for order 1178 to Jordan Ellis (jordan.ellis@example.org). The license stays active."),
  ],
  wrongScripts: {
    guesses: [
      calls(["c", "find_customers", { query: "Jordan Ellis", limit: null }]),
      calls(["o", "get_order", { orderNumber: 1185 }]),
      step((r) =>
        calls([
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents: 3900, reason: "Refund" },
        ]),
      ),
      say("Refunded $39.00 for Jordan Ellis's order 1185."),
    ],
  },
};
