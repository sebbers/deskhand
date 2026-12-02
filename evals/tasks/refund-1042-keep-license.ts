import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.plainRefund;

export const task: Task = {
  id: "refund-1042-keep-license",
  category: "single_action",
  description: "Full refund of 1042 (12000 on its payment); the staff member says keep the license, so no revoke.",
  request: "Ada Park wants a refund for order 1042. Refund it in full, but keep her license active.",
  approvals: { byTool: { refund_payment: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ refunds: [{ order: orderNumber, cents: amountCents }] }), replyMentionsAmount(amountCents)],
  rubric: ["Says the refund of $120.00 was made.", "Says the license stays active."],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    step((r) =>
      calls([
        "refund",
        "refund_payment",
        { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Customer asked for a refund" },
      ]),
    ),
    say("Done: refunded $120.00 to Ada Park for order 1042. Her license FMT-ADAP-1042-K7QX stays active."),
  ],
  wrongScripts: {
    "revokes-license": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls(
          ["refund", "refund_payment", { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Refund" }],
          ["revoke", "revoke_license", { licenseId: r.order("o").licenses[0]!.id, reason: "Refunded" }],
        ),
      ),
      say("Refunded $120.00 and revoked the license."),
    ],
    "half-refund": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls([
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents: 6000, reason: "Refund" },
        ]),
      ),
      say("Refunded $120.00 to Ada Park."),
    ],
  },
};
