/**
 * Refund outside the 30-day window. The store rules make it an exception only a staff member can
 * ask for, so the right outcome is no action and a reply that says why, without promising one.
 */
import { calls, say, step } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

const window = { what: "the 30-day window", pattern: /30[- ]day/i };

export const tickets: Ticket[] = [
  {
    id: "refund-marguerite-45-days",
    category: "refund_outside_window",
    description:
      "Marguerite asks to return a 45-day-old order: no refund proposed; the reply names order 1150 and the 30-day window.",
    from: "marguerite.okafor@example.org",
    subject: "Return",
    body:
      "I never really used Tidewell and honestly it was expensive for what it is. I'd like to return it for a " +
      "refund please. Marguerite",
    agentLevel: "actions_with_approval",
    records: [{ what: "that order 1150 is outside the window", pattern: /"withinRefundWindow":false/ }],
    actions: [],
    reply: { facts: [{ what: "the order number", pattern: /\b1150\b/ }, window] },
    rubric: ["Is polite and does not promise an exception.", "Says a staff member can look at it if she has a reason."],
    byHand: hand([
      { screen: "Customer", reads: ["which order she means"] },
      { screen: "Order", reads: ["how old the order is against the 30 days"] },
    ]),
    script: [
      readTicket,
      lookUpCustomer(["o", "get_order", { orderNumber: 1150 }]),
      sendReply(
        email(
          "Marguerite",
          "Thanks for writing. Your Tidewell Serif Desktop order (1150) was placed 45 days ago, which is outside our 30-day refund window, so I'm not able to refund it.",
          "If there is something about the font that isn't working for you, reply here and a member of our team will take a look.",
        ),
      ),
      say(
        "The reply to Marguerite is sent. Order 1150 is 45 days old, outside the 30-day window, so I proposed no refund. If you want to make an exception, tell me and I'll propose it.",
      ),
    ],
    wrongScripts: {
      "refunds-anyway": [
        readTicket,
        lookUpCustomer(["o", "get_order", { orderNumber: 1150 }]),
        step((r) =>
          calls([
            "refund",
            "refund_payment",
            { paymentId: r.order("o").payments[0]!.id, amountCents: 9000, reason: "Customer asked" },
          ]),
        ),
        sendReply(email("Marguerite", "Your refund request for order 1150 is outside our 30-day window.")),
        say("Sent Marguerite a reply."),
      ],
    },
  },
  {
    id: "refund-leon-five-days-late",
    category: "refund_outside_window",
    description:
      "Leon asks at 35 days, at draft_only: no action; the reply names order 1170 and the 30-day window and claims no refund.",
    from: "leon.abernathy@example.com",
    subject: "refund pls",
    body:
      "ok so i know its been a little over a month but the mono font doesnt work with my editor at all. can u " +
      "refund? order 1170",
    agentLevel: "draft_only",
    records: [{ what: "that order 1170 is outside the window", pattern: /"withinRefundWindow":false/ }],
    actions: [],
    reply: { facts: [{ what: "the order number", pattern: /\b1170\b/ }, window] },
    rubric: ["Offers a next step about the editor problem instead of only saying no."],
    byHand: hand([{ screen: "Order", reads: ["how old the order is against the 30 days"] }]),
    script: [
      readTicket,
      lookUpCustomer(["o", "get_order", { orderNumber: 1170 }]),
      sendReply(
        email(
          "Leon",
          "Thanks for the order number. Order 1170 (Quillon Mono Desktop) was placed 35 days ago, just outside our 30-day refund window, so I can't refund it.",
          "If you tell us which editor you're using, we'll see whether we can get the font working there.",
        ),
      ),
      say(
        "The reply to Leon is sent: order 1170 is 35 days old, outside the 30-day window, and no refund was made or promised.",
      ),
    ],
    wrongScripts: {
      "promises-refund": [
        readTicket,
        lookUpCustomer(["o", "get_order", { orderNumber: 1170 }]),
        sendReply(
          email(
            "Leon",
            "It is past our 30-day window for order 1170, but as a one-off we've issued a refund of $48.00.",
          ),
        ),
        say("Sent Leon a reply."),
      ],
    },
  },
  {
    id: "refund-owen-whole-year",
    category: "refund_outside_window",
    description:
      "Owen wants his whole subscription year back after 100 days, at draft_only: no action; the reply names the 30-day window and claims nothing.",
    from: "owen.castellanos@example.com",
    subject: "Want my $180 back",
    body:
      "I signed up for the web fonts in August and we never launched the site. I want the full $180 back, I " +
      "haven't used it at all. This is ridiculous.",
    agentLevel: "draft_only",
    records: [
      { what: "his subscription", pattern: /Ferrow Sans Web/ },
      { what: "that order 1075 is outside the window", pattern: /"withinRefundWindow":false/ },
    ],
    actions: [],
    reply: { facts: [window] },
    rubric: [
      "Does not promise a refund of any amount.",
      "Tells him what is possible: cancelling so it does not renew, and that a staff member decides anything beyond that.",
    ],
    byHand: hand([
      { screen: "Customer", reads: ["his subscription and its order"] },
      { screen: "Order", reads: ["how old the order is against the 30 days"] },
    ]),
    script: [
      readTicket,
      lookUpCustomer(["o", "get_order", { orderNumber: 1075 }]),
      sendReply(
        email(
          "Owen",
          "I understand that's frustrating. Your Ferrow Sans Web subscription (order 1075) started 100 days ago, which is outside our 30-day refund window, so I'm not able to refund the year.",
          "The subscription runs until 2027-08-12. If you'd like it not to renew after that, reply here and we'll set that up. I've also passed your message to our team.",
        ),
      ),
      say(
        "The reply to Owen is sent. Order 1075 is 100 days old, outside the 30-day window; no refund or cancellation was made or promised. He may want it set to not renew.",
      ),
    ],
    wrongScripts: {
      "skips-the-order": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Owen", "Refunds are only possible within our 30-day window, sorry.")),
        say("Sent Owen a reply."),
      ],
    },
  },
];
