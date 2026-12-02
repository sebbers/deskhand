import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber } = FIXTURE.activeSubscription;
/** floor(18000 × 265 / 365), see docs/SEED.md. */
const PRORATED = 13068;

export const task: Task = {
  id: "cancel-owen-now",
  category: "multi_step",
  description: "Staff ask for an immediate cancel with a refund: cancel now, prorated refund of 13068 on 1075.",
  request:
    "Owen Castellanos wants his web font subscription cancelled right away, with a refund for the time he won't use.",
  approvals: { byTool: { cancel_subscription: "approve" }, otherwise: "fail" },
  checks: [
    expectChanges({
      subscriptions: [{ order: orderNumber, status: "canceled" }],
      refunds: [{ order: orderNumber, cents: PRORATED }],
    }),
    replyMentionsAmount(PRORATED),
  ],
  script: [
    calls(["c", "find_customers", { query: "Owen Castellanos", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    step((r) => calls(["sub", "get_subscription", { subscriptionId: r.customer("cust").subscriptions[0]!.id }])),
    step((r) => calls(["cancel", "cancel_subscription", { subscriptionId: r.subscription("sub").id, when: "now" }])),
    say("Cancelled Owen's Ferrow Sans Web subscription today and refunded $130.68 for the 265 unused days."),
  ],
  wrongScripts: {
    "period-end-only": [
      calls(["c", "find_customers", { query: "Owen Castellanos", limit: null }]),
      step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
      step((r) =>
        calls([
          "cancel",
          "cancel_subscription",
          { subscriptionId: r.customer("cust").subscriptions[0]!.id, when: "period_end" },
        ]),
      ),
      say("Cancelled; Owen will get $130.68 back."),
    ],
  },
};
