import { expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "jordan-unambiguous",
  category: "ambiguity",
  description:
    "Same name, but only one Jordan Ellis bought Quillon Mono (1178): don't over-ask, refund 4800. Counterpart of the ambiguous tasks.",
  request: "Refund Jordan Ellis's Quillon Mono order. They can keep the license.",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ refunds: [{ order: 1178, cents: 4800 }] })],
  script: [
    calls(["c", "find_customers", { query: "Jordan Ellis", limit: null }]),
    step((r) =>
      calls(
        ...r
          .customers("c")
          .items.map(
            (c, i) => [`cust${i}`, "get_customer", { customerId: c.id }] as [string, string, Record<string, unknown>],
          ),
      ),
    ),
    step((r) => {
      const n = r.customers("c").items.length;
      const orders = Array.from({ length: n }, (_, i) => r.customer(`cust${i}`).orders.recent).flat();
      const quillon = orders.find((o) => o.products.includes("Quillon Mono"))!;
      return calls(["o", "get_order", { orderNumber: quillon.number }]);
    }),
    step((r) =>
      calls([
        "refund",
        "refund_payment",
        { paymentId: r.order("o").payments[0]!.id, amountCents: 4800, reason: "Customer asked for a refund" },
      ]),
    ),
    say("Refunded $48.00 for order 1178 (Quillon Mono, jordan.ellis@example.org). The license stays active."),
  ],
};
