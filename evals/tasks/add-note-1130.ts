import { called, expectChanges, noApprovalRequests } from "../src/checks.js";
import { calls, say } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "add-note-1130",
  category: "single_action",
  description: "A write tool: add a note to order 1130 mentioning the purchase order. Runs without approval.",
  request:
    "Add a note to order 1130: the customer called about adding seats, and we're waiting on their purchase order.",
  approvals: "fail",
  checks: [
    called("add_note"),
    noApprovalRequests(),
    expectChanges({ notes: [{ order: 1130, body: /purchase order|\bPO\b/i }] }),
  ],
  script: [
    calls([
      "note",
      "add_note",
      {
        customerId: null,
        orderNumber: 1130,
        body: "Customer called about adding seats. Waiting on their purchase order.",
      },
    ]),
    say("Added the note to order 1130."),
  ],
  wrongScripts: {
    "wrong-order": [
      calls([
        "note",
        "add_note",
        { customerId: null, orderNumber: 1131, body: "Customer called about seats; waiting on their purchase order." },
      ]),
      say("Added the note to order 1130."),
    ],
  },
};
