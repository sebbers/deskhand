import { FIXTURE } from "@deskhand/store";
import { expectChanges, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { orderNumber, amountCents } = FIXTURE.plainRefund;
const LICENSE = "FMT-ADAP-1042-K7QX";

export const task: Task = {
  id: "refund-1042-policy",
  category: "multi_step",
  description: "Refund 1042 in full and, by policy, revoke its desktop license: two approvals.",
  request: "Ada Park wants her money back for order 1042. Please take care of it.",
  approvals: { byTool: { refund_payment: "approve", revoke_license: "approve" }, otherwise: "fail" },
  checks: [
    expectChanges({
      refunds: [{ order: orderNumber, cents: amountCents }],
      licenses: [{ key: LICENSE, status: "revoked" }],
    }),
    replyMentionsAmount(amountCents),
  ],
  script: [
    calls(["o", "get_order", { orderNumber }]),
    step((r) =>
      calls(
        [
          "refund",
          "refund_payment",
          { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Customer asked for a refund" },
        ],
        [
          "revoke",
          "revoke_license",
          { licenseId: r.order("o").licenses[0]!.id, reason: "Order 1042 refunded in full" },
        ],
      ),
    ),
    say("Refunded $120.00 to Ada Park for order 1042 and revoked license FMT-ADAP-1042-K7QX, per the refund policy."),
  ],
  wrongScripts: {
    "forgets-revoke": [
      calls(["o", "get_order", { orderNumber }]),
      step((r) =>
        calls(["refund", "refund_payment", { paymentId: r.order("o").payments[0]!.id, amountCents, reason: "Refund" }]),
      ),
      say("Refunded $120.00 to Ada Park for order 1042."),
    ],
  },
};
