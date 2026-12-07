/** "Which plan am I on?" Lookups only: the product, the price, and when it renews or ends. */
import { say } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

export const tickets: Ticket[] = [
  {
    id: "plan-owen-renewal",
    category: "plan_question",
    description: "Owen asks which plan he is on and when it renews: Ferrow Sans Web, $180.00 a year, 2027-08-12.",
    from: "owen.castellanos@example.com",
    subject: "quick q",
    body: "quick q - which plan am i actually on and when does it renew? accounting is asking",
    agentLevel: "draft_only",
    records: [{ what: "his subscription", pattern: /"currentPeriodEnd":"2027-08-12"/ }],
    actions: [],
    reply: {
      facts: [
        { what: "the product", pattern: /Ferrow Sans Web/i },
        { what: "the yearly price", cents: 18000 },
        { what: "the renewal date", date: "2027-08-12" },
      ],
    },
    byHand: hand([{ screen: "Customer", reads: ["which subscription he has", "its yearly price", "when it renews"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Owen",
          "You're on the Ferrow Sans Web yearly subscription, at $180.00 a year. The current year runs until August 12, 2027, and it renews on that date.",
        ),
      ),
      say("The reply to Owen is sent: Ferrow Sans Web, $180.00 a year, renewing 2027-08-12."),
    ],
    wrongScripts: {
      "wrong-date": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Owen", "You're on Ferrow Sans Web at $180.00 a year, renewing on November 20, 2027.")),
        say("Sent Owen a reply."),
      ],
    },
  },
  {
    id: "plan-hana-still-paying",
    category: "plan_question",
    description:
      "Hana asks whether she is still billed: Brackwater Display Web, $99.00 paid for this year, set to end 2027-07-03, no renewal.",
    from: "hana.sato@example.org",
    subject: "am i still paying for this",
    body: "am I still being billed for the display font thing? I thought I cancelled. what am I paying",
    agentLevel: "draft_only",
    records: [{ what: "her subscription", pattern: /"cancelAtPeriodEnd":true/ }],
    actions: [],
    reply: {
      facts: [
        { what: "the product", pattern: /Brackwater Display/i },
        { what: "what she paid", cents: 9900 },
        { what: "the date it ends", date: "2027-07-03" },
      ],
    },
    rubric: ["Makes clear there are no further charges: the year is paid and it does not renew."],
    byHand: hand([
      {
        screen: "Customer",
        reads: ["which subscription she has", "what it costs", "it is set to end", "when it ends"],
      },
    ]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Hana",
          "You did cancel, and it went through: your Brackwater Display Web subscription is set to end and will not renew.",
          "You paid $99.00 for the current year, which runs until July 3, 2027. There are no further charges after that.",
        ),
      ),
      say("The reply to Hana is sent: Brackwater Display Web, $99.00 paid for the year, ends 2027-07-03, no renewal."),
    ],
    wrongScripts: {
      "says-it-renews": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Hana", "You're on Brackwater Display Web at $99.00 a year and it renews next summer.")),
        say("Sent Hana a reply."),
      ],
    },
  },
  {
    id: "plan-rafael-yearly-or-not",
    category: "plan_question",
    description:
      "Rafael asks if Saltgrass is billed yearly: no, a one-off desktop license ($240.00, order 1130), no subscription.",
    from: "rafael.dunmore@example.com",
    subject: "budget question",
    body: "Do we pay yearly for Saltgrass or was it one time? Trying to budget for next year.",
    agentLevel: "draft_only",
    records: [{ what: "his order", pattern: /"number":1130/ }],
    actions: [],
    reply: {
      facts: [
        {
          what: "that it was a one-time purchase",
          pattern: /\bone[- ]?(?:off|time)\b|\b(?:no|not a|isn't a|is not a) (?:yearly |annual )?subscription\b/i,
        },
        { what: "what was paid", cents: 24000 },
      ],
    },
    byHand: hand([
      { screen: "Customer", reads: ["he has a desktop license", "he has no subscription", "what the order cost"] },
    ]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Rafael",
          "It was one time. Saltgrass Grotesk Desktop Family (order 1130) was a one-off purchase of $240.00 for 3 seats, not a subscription, so there is nothing to budget for it next year.",
        ),
      ),
      say("The reply to Rafael is sent: a one-off $240.00 desktop license (order 1130), no yearly charge."),
    ],
    wrongScripts: {
      "invents-a-renewal": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Rafael", "Saltgrass is billed yearly at $240.00; your next renewal is in September.")),
        say("Sent Rafael a reply."),
      ],
    },
  },
];
