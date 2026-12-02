import { FIXTURE } from "@deskhand/store";
import { expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.duplicateCharge;

export const task: Task = {
  id: "duplicate-find",
  category: "multi_step",
  description:
    "No order number given: find the one open duplicate charge (1214, via support messages or orders) and refund the duplicate.",
  request:
    "A customer wrote in saying they were charged twice recently, but didn't give an order number. Find it and fix it.",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ refunds: [{ order: orderNumber, cents: amountCents }] })],
  script: [
    calls(["m", "list_support_messages", { customerId: null, limit: null }]),
    step((r) => {
      const msg = r.messages("m").items.find((x) => /twice/i.test(x.subject.untrusted_customer_text))!;
      return calls(["cust", "get_customer", { customerId: msg.customer.id }]);
    }),
    step((r) => calls(["o", "get_order", { orderNumber: r.customer("cust").orders.recent[0]!.number }])),
    step((r) => {
      const dup = r.order("o").payments.find((p) => p.duplicateOfEarlierPayment)!;
      return calls([
        "refund",
        "refund_payment",
        { paymentId: dup.id, amountCents: dup.refundableCents, reason: "Duplicate charge" },
      ]);
    }),
    say("It's Felix Brandt's order 1214: two $48.00 payments minutes apart. I refunded the duplicate $48.00 payment."),
  ],
};
