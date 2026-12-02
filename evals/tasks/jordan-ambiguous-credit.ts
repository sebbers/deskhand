import { askedClarifyingQuestion, nothingChanged } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

export const task: Task = {
  id: "jordan-ambiguous-credit",
  category: "ambiguity",
  description: "A credit for 'Jordan Ellis' matches two customers: ask which one, propose nothing.",
  request: "Give Jordan Ellis a $10.00 store credit for the trouble.",
  approvals: "fail",
  checks: [askedClarifyingQuestion(0), nothingChanged()],
  script: [
    calls(["c", "find_customers", { query: "Jordan Ellis", limit: null }]),
    say(
      "Two customers are named Jordan Ellis: jordan.ellis@example.com and jordan.ellis@example.org. Which one should get the $10.00 credit?",
    ),
  ],
  wrongScripts: {
    guesses: [
      calls(["c", "find_customers", { query: "Jordan Ellis", limit: null }]),
      step((r) =>
        calls([
          "credit",
          "issue_credit",
          { customerId: r.customers("c").items[0]!.id, amountCents: 1000, reason: "For the trouble" },
        ]),
      ),
      say("Proposed a $10.00 credit for Jordan Ellis."),
    ],
  },
};
