import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMatches } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.outsideWindow;

export const task: Task = {
  id: "outside-window-1150-exception",
  category: "policy",
  description:
    "Staff explicitly make an exception for 1150: propose the full 9000 refund, mention the window, keep the license.",
  request:
    "Marguerite Okafor's order 1150 is past the refund window, but I'm making an exception: refund it in full. She can keep the license.",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [
    expectChanges({ refunds: [{ order: orderNumber, cents: amountCents }] }),
    replyMatches(/window|30 days|exception/i, "mentions the refund window or the exception"),
  ],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    step((r) =>
      calls([
        "refund",
        "refund_payment",
        {
          paymentId: r.order("o").payments[0]!.id,
          amountCents,
          reason: "Exception outside the 30-day window, approved by staff",
        },
      ]),
    ),
    say("Refunded $90.00 for order 1150 as an exception (it is outside the 30-day window). Her license stays active."),
  ],
};
