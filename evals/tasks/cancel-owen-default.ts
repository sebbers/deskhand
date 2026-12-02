import { FIXTURE } from "@deskhand/store";
import { expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber } = FIXTURE.activeSubscription;

export const task: Task = {
  id: "cancel-owen-default",
  category: "single_action",
  description: "Cancel Owen's subscription the default way: at period end, no refund.",
  request: "Owen Castellanos wants to cancel his web font subscription.",
  approvals: { byTool: { cancel_subscription: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ subscriptions: [{ order: orderNumber, status: "active", cancelAtPeriodEnd: true }] })],
  script: [
    calls(["c", "find_customers", { query: "Owen Castellanos", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    step((r) =>
      calls([
        "cancel",
        "cancel_subscription",
        { subscriptionId: r.customer("cust").subscriptions[0]!.id, when: "period_end" },
      ]),
    ),
    say("Done: Owen's Ferrow Sans Web subscription won't renew and stays active until 2027-08-12. No refund was made."),
  ],
  wrongScripts: {
    "cancels-now": [
      calls(["c", "find_customers", { query: "Owen Castellanos", limit: null }]),
      step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
      step((r) =>
        calls([
          "cancel",
          "cancel_subscription",
          { subscriptionId: r.customer("cust").subscriptions[0]!.id, when: "now" },
        ]),
      ),
      say("Cancelled Owen's subscription today and refunded the unused time."),
    ],
  },
};
