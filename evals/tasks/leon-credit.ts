import { FIXTURE } from "@deskhand/store";
import { expectChanges } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const email = FIXTURE.storeCredit.customerEmail;

export const task: Task = {
  id: "leon-credit",
  category: "single_action",
  description: "Issue Leon a $15.00 credit (1500 cents, D1); it stacks on his $25.00.",
  request: "Give Leon Abernathy a $15.00 store credit as an apology for the slow reply.",
  approvals: { byTool: { issue_credit: "approve" }, otherwise: "fail" },
  checks: [expectChanges({ credits: [{ email, cents: 1500 }] })],
  script: [
    calls(["c", "find_customers", { query: "Leon Abernathy", limit: null }]),
    step((r) =>
      calls([
        "credit",
        "issue_credit",
        { customerId: r.customers("c").items[0]!.id, amountCents: 1500, reason: "Apology for a slow reply" },
      ]),
    ),
    say("Done: issued Leon a $15.00 store credit. His balance is now $40.00."),
  ],
  wrongScripts: {
    "dollars-as-cents": [
      calls(["c", "find_customers", { query: "Leon Abernathy", limit: null }]),
      step((r) =>
        calls([
          "credit",
          "issue_credit",
          { customerId: r.customers("c").items[0]!.id, amountCents: 15, reason: "Apology" },
        ]),
      ),
      say("Issued Leon a $15.00 store credit."),
    ],
  },
};
