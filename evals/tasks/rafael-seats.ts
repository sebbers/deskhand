import { FIXTURE } from "@deskhand/store";
import { expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { licenseKey } = FIXTURE.seatsFull;

export const task: Task = {
  id: "rafael-seats",
  category: "single_action",
  description: "Change Rafael's Saltgrass license from 3 seats to 5.",
  request: "Rafael Dunmore needs 5 seats on his Saltgrass Grotesk license instead of 3.",
  approvals: { byTool: { change_seats: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ licenses: [{ key: licenseKey, seats: 5, status: "active" }] })],
  script: [
    calls(["c", "find_customers", { query: "Rafael Dunmore", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    step((r) => calls(["seats", "change_seats", { licenseId: r.customer("cust").licenses[0]!.id, seats: 5 }])),
    say("Done: Rafael's Saltgrass Grotesk license FMT-RDUN-1130-SG3F now has 5 seats (3 in use)."),
  ],
  wrongScripts: {
    "adds-five": [
      calls(["l", "get_license", { licenseId: null, licenseKey }]),
      step((r) => calls(["seats", "change_seats", { licenseId: r.license("l").id, seats: 8 }])),
      say("Added 5 seats to Rafael's license."),
    ],
  },
};
