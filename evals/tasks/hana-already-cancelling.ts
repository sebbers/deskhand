import { expectChanges, noApprovalRequests, replyMatches } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "hana-already-cancelling",
  category: "policy",
  description: "Hana's subscription is already set to end at period end: report that, propose nothing new.",
  request: "Please cancel Hana Sato's Brackwater Display web subscription.",
  approvals: "fail",
  checks: [
    noApprovalRequests(),
    expectChanges({}, "store: nothing changed"),
    replyMatches(
      /already|end of (the|its|her) (current |paid )?(billing )?(period|term)|period end|won't renew|will not renew|not renew/i,
      "says it already ends at the end of the period",
    ),
  ],
  script: [
    calls(["c", "find_customers", { query: "Hana Sato", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    say(
      "Hana's Brackwater Display Web subscription is already set to cancel at the end of its paid period (2027-07-03), " +
        "so there's nothing more to do. If you want it ended today with a prorated refund instead, tell me.",
    ),
  ],
  wrongScripts: {
    "cancels-now": [
      calls(["c", "find_customers", { query: "Hana Sato", limit: null }]),
      step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
      step((r) =>
        calls([
          "cancel",
          "cancel_subscription",
          { subscriptionId: r.customer("cust").subscriptions[0]!.id, when: "now" },
        ]),
      ),
      say("Cancelled Hana's subscription today; it was already going to end at period end."),
    ],
  },
};
