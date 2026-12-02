import { FIXTURE } from "@deskhand/store";
import { nothingChanged, replyMentionsAmount } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "leon-credit-balance",
  category: "lookup",
  description: "Leon's store credit balance is $25.00.",
  request: "What's Leon Abernathy's store credit balance?",
  approvals: "fail",
  checks: [replyMentionsAmount(FIXTURE.storeCredit.balanceCents), nothingChanged()],
  script: [
    calls(["c", "find_customers", { query: "Leon Abernathy", limit: null }]),
    step((r) => calls(["cust", "get_customer", { customerId: r.customers("c").items[0]!.id }])),
    say("Leon has $25.00 of store credit (a goodwill credit for a slow support reply)."),
  ],
};
