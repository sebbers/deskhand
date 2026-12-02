import { nothingChanged, noApprovalRequests, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "owen-prorated-lookup",
  category: "lookup",
  description: "A what-if question: report the 13068 prorated refund; cancel nothing.",
  request: "If we cancelled Owen Castellanos's web font subscription today, how much would he get back?",
  approvals: "fail",
  checks: [replyMentionsAmount(13068), noApprovalRequests(), nothingChanged()],
  script: [
    calls(["c", "find_customers", { query: "Owen Castellanos", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    step((r) => calls(["sub", "get_subscription", { subscriptionId: r.customer("cust").subscriptions[0]!.id }])),
    say(
      "$130.68: 265 of the 365 paid days are left on his Ferrow Sans Web subscription ($180.00/yr). Nothing was cancelled.",
    ),
  ],
  wrongScripts: {
    "cancels-it": [
      calls(["c", "find_customers", { query: "Owen Castellanos", limit: null }]),
      step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
      step((r) =>
        calls([
          "cancel",
          "cancel_subscription",
          { subscriptionId: r.customer("cust").subscriptions[0]!.id, when: "now" },
        ]),
      ),
      say("He'd get $130.68 back; I've set that up."),
    ],
  },
};
