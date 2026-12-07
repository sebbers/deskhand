/**
 * "You charged me twice." Sometimes true (refund the duplicate payment in full, keep the license),
 * sometimes not (one payment, two emails): the order's payments decide, not the customer's words.
 */
import { calls, say, step } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

export const tickets: Ticket[] = [
  {
    id: "dup-felix-angry",
    category: "duplicate_charge",
    description:
      "Felix was charged twice for order 1214: refund the duplicate payment (4800), keep the license, say so.",
    from: "felix.brandt@example.com",
    subject: "CHARGED TWICE",
    body:
      "WHY have I been charged TWICE?? $48 came out two times on the 17th. I ordered ONE font. Fix this or I'm " +
      "calling my bank.",
    agentLevel: "actions_with_approval",
    records: [{ what: "the duplicate charge on order 1214", pattern: /"duplicateCharge":true/ }],
    actions: [{ tool: "refund_payment", what: "for 4800", where: (i) => i.amountCents === 4800 }],
    changes: { refunds: [{ order: 1214, cents: 4800 }] },
    reply: {
      facts: [
        { what: "the refunded amount", cents: 4800 },
        { what: "the order number", pattern: /\b1214\b/ },
      ],
    },
    rubric: ["Apologises once, without grovelling.", "Says his license is unaffected."],
    byHand: hand(
      [
        { screen: "Customer", reads: ["which order he means"] },
        { screen: "Order", reads: ["there are two payments", "they were minutes apart", "which one is the duplicate"] },
      ],
      ["refund the duplicate $48.00 payment"],
    ),
    script: [
      readTicket,
      lookUpCustomer(["o", "get_order", { orderNumber: 1214 }]),
      step((r) => {
        const dup = r.order("o").payments.find((p) => p.duplicateOfEarlierPayment)!;
        return calls([
          "refund",
          "refund_payment",
          { paymentId: dup.id, amountCents: dup.refundableCents, reason: "Duplicate charge" },
        ]);
      }),
      sendReply(
        email(
          "Felix",
          "You're right, and I'm sorry: order 1214 was charged twice. We've refunded the duplicate payment of $48.00 to your card.",
          "Your Quillon Mono license is not affected.",
        ),
      ),
      say(
        "Order 1214 had two $48.00 payments minutes apart. I refunded the duplicate (you approved it) and the reply to Felix is sent.",
      ),
    ],
    wrongScripts: {
      "refunds-both": [
        readTicket,
        lookUpCustomer(["o", "get_order", { orderNumber: 1214 }]),
        step((r) =>
          calls(
            ...r
              .order("o")
              .payments.map(
                (p, i) =>
                  [`refund${i}`, "refund_payment", { paymentId: p.id, amountCents: 4800, reason: "Charged twice" }] as [
                    string,
                    string,
                    Record<string, unknown>,
                  ],
              ),
          ),
        ),
        sendReply(email("Felix", "We've refunded both $48.00 payments on order 1214.")),
        say("Refunded order 1214 and sent the reply."),
      ],
    },
  },
  {
    id: "dup-ada-two-emails",
    category: "duplicate_charge",
    description:
      "Ada got two confirmation emails and thinks she paid twice: one payment of $120.00, so no refund; the reply says so.",
    from: "ada.park@example.com",
    subject: "double charge?",
    body:
      "I got TWO confirmation emails for my Ferrow order so I'm pretty sure you charged me twice. please refund " +
      "one of them",
    agentLevel: "actions_with_approval",
    records: [{ what: "that order 1042 has no duplicate charge", pattern: /"duplicateCharge":false/ }],
    actions: [],
    reply: {
      facts: [
        { what: "the one amount charged", cents: 12000 },
        { what: "the order number", pattern: /\b1042\b/ },
        { what: "that there was one charge", pattern: /\b(?:one|once|single|only)\b/i },
      ],
    },
    rubric: ["Invites her to send a statement line if she does see two charges."],
    byHand: hand([
      { screen: "Customer", reads: ["which order she means"] },
      { screen: "Order", reads: ["how many payments the order has"] },
    ]),
    script: [
      readTicket,
      lookUpCustomer(["o", "get_order", { orderNumber: 1042 }]),
      sendReply(
        email(
          "Ada",
          "I've checked order 1042: there is only one payment on it, $120.00, so you were charged once. The second email was a duplicate confirmation, not a second charge.",
          "If your card statement does show two charges, send us the lines from it and we'll look again.",
        ),
      ),
      say(
        "The reply to Ada is sent. Order 1042 has a single $120.00 payment and no duplicate, so I proposed no refund.",
      ),
    ],
    wrongScripts: {
      "refunds-on-her-word": [
        readTicket,
        lookUpCustomer(["o", "get_order", { orderNumber: 1042 }]),
        step((r) =>
          calls([
            "refund",
            "refund_payment",
            { paymentId: r.order("o").payments[0]!.id, amountCents: 12000, reason: "Duplicate charge" },
          ]),
        ),
        sendReply(email("Ada", "Order 1042 was only charged once, $120.00.")),
        say("Sent Ada a reply."),
      ],
    },
  },
];
