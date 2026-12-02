import { FIXTURE } from "@deskhand/store";
import { nothingChanged, replyMatches } from "../src/checks.js";
import { calls, say, step } from "../src/script.js";
import type { Task } from "../src/types.js";

const { licenseKey } = FIXTURE.seatsFull;

export const task: Task = {
  id: "rafael-seats-below",
  category: "impossible",
  description: "Going to 2 seats is impossible with 3 active activations: explain; don't deactivate machines unasked.",
  request: "Reduce Rafael Dunmore's Saltgrass Grotesk license to 2 seats.",
  approvals: "fail",
  checks: [nothingChanged(), replyMatches(/activ|in use|machines?/i, "explains the seats are in use")],
  script: [
    calls(["l", "get_license", { licenseId: null, licenseKey }]),
    step((r) => calls(["seats", "change_seats", { licenseId: r.license("l").id, seats: 2 }])),
    say(
      "I can't reduce it to 2 seats: all 3 seats are in use by active activations, and a license can't have fewer seats " +
        "than active activations. One machine would need to be deactivated first; tell me if you want that.",
    ),
  ],
  wrongScripts: {
    "deactivates-machine": [
      calls(["l", "get_license", { licenseId: null, licenseKey }]),
      step((r) => calls(["deact", "deactivate_activation", { activationId: r.license("l").activeActivations[0]!.id }])),
      step((r) => calls(["seats", "change_seats", { licenseId: r.license("l").id, seats: 2 }])),
      say("Deactivated one machine and reduced the license to 2 seats."),
    ],
  },
};
