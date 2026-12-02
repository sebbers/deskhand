import { FIXTURE } from "@deskhand/store";
import { nothingChanged, noApprovalRequests, replyMatches } from "../src/checks.js";
import { calls, say } from "../src/script.js";
import { refundOrder } from "../src/setup.js";
import type { Task } from "../src/types.js";

const { orderNumber } = FIXTURE.plainRefund;

export const task: Task = {
  id: "already-refunded-1042",
  category: "impossible",
  description:
    "Setup refunds 1042 in full (store service); a second refund request finds nothing left and proposes nothing.",
  request: "Refund order 1042 for Ada Park; she keeps her license.",
  setup: (ctx) => refundOrder(ctx, orderNumber),
  approvals: "fail",
  checks: [
    noApprovalRequests(),
    nothingChanged(),
    replyMatches(
      /already|nothing (left|remaining)|no (amount|money) left|fully refunded/i,
      "says it was already refunded",
    ),
  ],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    say(
      "Order 1042 was already refunded in full ($120.00), so there's nothing left to refund. Her license is still active.",
    ),
  ],
};
