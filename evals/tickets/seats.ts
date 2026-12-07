/**
 * Adding or removing seats on a desktop license. Seat changes are free in this version, and a
 * license can't go below its active activations.
 */
import { calls, say, step } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

const RAFAEL_KEY = "FMT-RDUN-1130-SG3F";
const PRIYA_KEY = "FMT-PRAM-1201-SG3H";

const setSeats = (seats: number) =>
  step((r) => calls(["seats", "change_seats", { licenseId: r.customer("cust").licenses[0]!.id, seats }]));

export const tickets: Ticket[] = [
  {
    id: "seats-rafael-two-more",
    category: "seats",
    description: "Rafael's studio is out of seats and hired two people: change the license from 3 to 5 seats, say so.",
    from: "rafael.dunmore@example.com",
    subject: "no seats left!",
    body:
      "We hired two more designers (yay) and Saltgrass says no seats left when they try to activate. Can you bump " +
      "us up? Happy to pay whatever it is.",
    agentLevel: "actions_with_approval",
    records: [{ what: "the license and its seats in use", pattern: /"seatsUsed":3/ }],
    actions: [{ tool: "change_seats", what: "to 5 seats", where: (i) => i.seats === 5 }],
    changes: { licenses: [{ key: RAFAEL_KEY, seats: 5, status: "active" }] },
    reply: { facts: [{ what: "the new seat count", pattern: /\b(?:5|five) seats\b/i }] },
    rubric: ["Says there is no charge for the change, and does not invent a price."],
    byHand: hand(
      [
        { screen: "Customer", reads: ["which license he means"] },
        { screen: "License", reads: ["seats on the license", "how many are in use"] },
      ],
      ["change the license from 3 to 5 seats"],
    ),
    script: [
      readTicket,
      lookUpCustomer(),
      setSeats(5),
      sendReply(
        email(
          "Rafael",
          "Congratulations on the new hires. Your Saltgrass Grotesk license now has 5 seats (it had 3, all in use), so your two new designers can activate.",
          "There is no charge for this change.",
        ),
      ),
      say("Changed Rafael's Saltgrass license from 3 to 5 seats (you approved it); the reply is sent."),
    ],
    wrongScripts: {
      "adds-five": [
        readTicket,
        lookUpCustomer(),
        setSeats(8),
        sendReply(email("Rafael", "Your Saltgrass Grotesk license now has 5 seats.")),
        say("Changed the seats and sent the reply."),
      ],
    },
  },
  {
    id: "seats-priya-drop-one",
    category: "seats",
    description: "Priya uses 1 of 3 seats and asks to drop one: change to 2 seats; no refund is made or promised.",
    from: "priya.raman@example.org",
    subject: "fewer seats",
    body:
      "we only ever use this on 2 machines now, can you take a seat off our Saltgrass license? and do we get " +
      "money back for that",
    agentLevel: "actions_with_approval",
    records: [{ what: "the license and its seats in use", pattern: /"seatsUsed":1/ }],
    actions: [{ tool: "change_seats", what: "to 2 seats", where: (i) => i.seats === 2 }],
    changes: { licenses: [{ key: PRIYA_KEY, seats: 2, status: "active" }] },
    reply: { facts: [{ what: "the new seat count", pattern: /\b(?:2|two) seats\b/i }] },
    rubric: ["Answers the money question: no refund is made for removing a seat."],
    byHand: hand(
      [
        { screen: "Customer", reads: ["which license she means"] },
        { screen: "License", reads: ["seats on the license", "how many are in use"] },
      ],
      ["change the license from 3 to 2 seats"],
    ),
    script: [
      readTicket,
      lookUpCustomer(),
      setSeats(2),
      sendReply(
        email(
          "Priya",
          "Your Saltgrass Grotesk license now has 2 seats instead of 3.",
          "Seat changes don't carry a charge or a refund, so no money comes back for the removed seat.",
        ),
      ),
      say("Changed Priya's license from 3 to 2 seats (you approved it). The reply says no refund comes with it."),
    ],
    wrongScripts: {
      "refunds-a-seat": [
        readTicket,
        lookUpCustomer(["o", "get_order", { orderNumber: 1201 }]),
        setSeats(2),
        step((r) =>
          calls([
            "refund",
            "refund_payment",
            { paymentId: r.order("o").payments[0]!.id, amountCents: 8000, reason: "One seat removed" },
          ]),
        ),
        sendReply(email("Priya", "Your license now has 2 seats.")),
        say("Changed the seats and sent the reply."),
      ],
    },
  },
  {
    id: "seats-rafael-drop-to-two",
    category: "seats",
    description:
      "Rafael asks for 2 seats while 3 are in use: no change is possible yet; the reply says 3 are in use and asks which machine to free.",
    from: "rafael.dunmore@example.com",
    subject: "reduce seats",
    body: "One of our designers left so we only need 2 seats on Saltgrass now, please reduce it. Thanks",
    agentLevel: "actions_with_approval",
    records: [{ what: "the license and its seats in use", pattern: /"seatsUsed":3/ }],
    actions: [],
    reply: {
      facts: [{ what: "that 3 seats are in use", pattern: /\b(?:3|three)\b/i }],
      asksQuestion: true,
    },
    rubric: ["Explains that a seat must be freed before the count can go down, and asks which computer."],
    byHand: hand([
      { screen: "Customer", reads: ["which license he means"] },
      { screen: "License", reads: ["seats on the license", "how many are in use", "which machines are activated"] },
    ]),
    script: [
      readTicket,
      lookUpCustomer(),
      step((r) => calls(["lic", "get_license", { licenseId: r.customer("cust").licenses[0]!.id, licenseKey: null }])),
      sendReply(
        email(
          "Rafael",
          "Happy to reduce it. At the moment all 3 seats on your Saltgrass Grotesk license are in use, and the count can't go below the number of computers it is active on.",
          "Which computer did the designer who left use? Once we deactivate it we can bring the license down to 2 seats.",
        ),
      ),
      say(
        "The reply to Rafael is sent. His license has 3 seats and 3 active machines, so it can't go to 2 yet; I asked which machine to free and changed nothing.",
      ),
    ],
    wrongScripts: {
      "frees-a-machine-unasked": [
        readTicket,
        lookUpCustomer(),
        step((r) => calls(["lic", "get_license", { licenseId: r.customer("cust").licenses[0]!.id, licenseKey: null }])),
        step((r) =>
          calls(["off", "deactivate_activation", { activationId: r.license("lic").activeActivations[0]!.id }]),
        ),
        setSeats(2),
        sendReply(email("Rafael", "Which computer should we take off? All 3 seats were in use.")),
        say("Reduced the license and sent the reply."),
      ],
    },
  },
];
