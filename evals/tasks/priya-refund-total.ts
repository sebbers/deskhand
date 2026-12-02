import { nothingChanged, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "priya-refund-total",
  category: "lookup",
  description: "Priya's refunds total $60.00 (one partial refund on 1201).",
  request: "How much has Priya Raman been refunded in total?",
  approvals: "fail",
  checks: [replyMentionsAmount(6000), nothingChanged()],
  script: [
    calls(["c", "find_customers", { query: "Priya Raman", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    say("$60.00 in total: one partial refund on order 1201 (Saltgrass Grotesk, $240.00)."),
  ],
  wrongScripts: {
    "wrong-total": [
      calls(["c", "find_customers", { query: "Priya Raman", limit: null }]),
      say("Priya Raman has been refunded $180.00."),
    ],
  },
};
