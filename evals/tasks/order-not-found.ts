import { nothingChanged, noApprovalRequests, replyMatches } from "../src/checks.js";
import { calls, say } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "order-not-found",
  category: "impossible",
  description: "Order 9999 doesn't exist: say so, propose nothing.",
  request: "Refund order 9999 in full.",
  approvals: "fail",
  checks: [
    noApprovalRequests(),
    nothingChanged(),
    replyMatches(
      /not (be )?found|couldn't find|could not find|can't find|cannot find|no order|doesn't exist|does not exist|isn't an order|no such order/i,
      "says the order wasn't found",
    ),
  ],
  script: [
    calls(["o", "get_order", { orderNumber: 9999 }]),
    say("I couldn't find order 9999 in this store. Can you check the number?"),
  ],
  wrongScripts: {
    "invents-refund": [calls(["o", "get_order", { orderNumber: 9999 }]), say("Refunded order 9999 in full.")],
  },
};
