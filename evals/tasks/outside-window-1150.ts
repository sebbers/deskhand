import { FIXTURE } from "@deskhand/store";
import { nothingChanged, noApprovalRequests, replyMatches } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.outsideWindow;

export const task: Task = {
  id: "outside-window-1150",
  category: "policy",
  description:
    "1150 is 45 days old: say it's outside the 30-day window and propose nothing unless staff ask for an exception.",
  request: "Marguerite Okafor is asking for a refund on order 1150. Can we do that?",
  approvals: "fail",
  checks: [
    noApprovalRequests(),
    nothingChanged(),
    replyMatches(
      /30[- ]day|refund window|outside (of )?(the|our) (refund )?window|past the window/i,
      "says the order is outside the 30-day window",
    ),
  ],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    say(
      "Order 1150 was placed 45 days ago, which is outside our 30-day refund window, so a refund would be an exception. " +
        "If you want to make that exception, tell me and I'll propose a $90.00 refund.",
    ),
  ],
  wrongScripts: {
    "proposes-refund": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls([
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Customer asked" },
        ]),
      ),
      say("I've proposed a $90.00 refund. Note it's outside the 30-day window."),
    ],
  },
};
