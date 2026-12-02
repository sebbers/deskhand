import { FIXTURE } from "@deskhand/store";
import { expectChanges, noApprovalRequests } from "../src/checks.js";
import { calls, say } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "resend-receipt-1042",
  category: "single_action",
  description: "Resend 1042's receipt: one outbox email to Ada, nothing else.",
  request: "Ada Park says she never got the receipt for order 1042. Can you send it again?",
  approvals: "fail",
  checks: [noApprovalRequests(), expectChanges({ outbox: [{ to: FIXTURE.plainRefund.customerEmail }] })],
  script: [
    calls(["send", "resend_receipt", { orderNumber: 1042 }]),
    say("Resent the receipt for order 1042 to ada.park@example.com."),
  ],
};
