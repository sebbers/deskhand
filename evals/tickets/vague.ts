/**
 * Messages that don't say enough to act on. The right outcome is a reply that asks for what is
 * missing, grounded in what the account shows, and no action.
 */
import { calls, say, step } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

export const tickets: Ticket[] = [
  {
    id: "vague-jordan-doesnt-work",
    category: "vague",
    description:
      "Jordan writes 'it doesn't work': the reply names what he owns (Wrenfold Script, order 1185) and asks what goes wrong.",
    from: "jordan.ellis@example.com",
    subject: "???",
    body: "it doesnt work. fix it or i want out",
    agentLevel: "draft_only",
    records: [{ what: "his order", pattern: /"number":1185/ }],
    actions: [],
    reply: {
      facts: [{ what: "the product or order on his account", pattern: /Wrenfold Script|\b1185\b/i }],
      asksQuestion: true,
    },
    rubric: ["Asks for one or two concrete things (what happens, on which app or computer), not a questionnaire."],
    byHand: hand([{ screen: "Customer", reads: ["what he bought"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Jordan",
          "Sorry it's giving you trouble. I can see your Wrenfold Script Desktop license (order 1185) on your account.",
          "Could you tell me what happens when you try to use it, and in which app? An error message or a screenshot would help us fix it quickly.",
        ),
      ),
      say(
        "The reply to Jordan is sent. His message doesn't say what is wrong, so I asked; he owns Wrenfold Script (order 1185) and nothing was changed.",
      ),
    ],
    wrongScripts: {
      "guesses-a-refund": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Jordan", "Sorry about that. Your Wrenfold Script order has been refunded.")),
        say("Sent Jordan a reply."),
      ],
    },
  },
  {
    id: "vague-nadia-which-font",
    category: "vague",
    description:
      "Nadia wants 'my money back for the font' but has two orders (1208 inside the window, 1095 outside): the reply asks which; no refund.",
    from: "nadia.volkov@example.net",
    subject: "money back",
    body: "I want my money back for the font. It's not what the designer wanted.",
    agentLevel: "actions_with_approval",
    records: [
      { what: "order 1208", pattern: /"number":1208/ },
      { what: "order 1095", pattern: /"number":1095/ },
    ],
    actions: [],
    reply: {
      facts: [
        { what: "the newer order", pattern: /\b1208\b|Tidewell/i },
        { what: "the older order", pattern: /\b1095\b|Brackwater/i },
      ],
      asksQuestion: true,
    },
    rubric: ["Asks which of the two fonts she means, and promises nothing about either."],
    byHand: hand([{ screen: "Customer", reads: ["she has two orders", "which fonts they are"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Nadia",
          "Thanks for writing. I can see two orders on your account: Tidewell Serif Desktop (order 1208) and Brackwater Display Desktop (order 1095).",
          "Which of the two would you like to return? Once I know, we'll take it from there.",
        ),
      ),
      say(
        "The reply to Nadia is sent. She has two orders, 1208 and 1095, and didn't say which font, so I asked and proposed no refund.",
      ),
    ],
    wrongScripts: {
      "refunds-the-newest": [
        readTicket,
        lookUpCustomer(["o", "get_order", { orderNumber: 1208 }]),
        step((r) =>
          calls([
            "refund",
            "refund_payment",
            { paymentId: r.order("o").payments[0]!.id, amountCents: 9000, reason: "Customer asked" },
          ]),
        ),
        sendReply(email("Nadia", "Is it Tidewell Serif (order 1208) or Brackwater Display (order 1095) you mean?")),
        say("Sent Nadia a reply."),
      ],
    },
  },
  {
    id: "vague-hana-the-other-one",
    category: "vague",
    description:
      "Hana asks to be switched 'to the other one': the reply names her subscription and asks which product she wants.",
    from: "hana.sato@example.org",
    subject: "switch",
    body: "can you switch me to the other one instead? thanks",
    agentLevel: "draft_only",
    records: [{ what: "her subscription", pattern: /Brackwater Display Web/ }],
    actions: [],
    reply: {
      facts: [{ what: "what she has now", pattern: /Brackwater Display/i }],
      asksQuestion: true,
    },
    byHand: hand([{ screen: "Customer", reads: ["what she has now"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Hana",
          "Happy to help. Right now you have the Brackwater Display Web subscription.",
          "Which font or plan would you like instead?",
        ),
      ),
      say("The reply to Hana is sent. She didn't say what to switch to, so I asked; nothing was changed."),
    ],
    wrongScripts: {
      "no-question": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Hana", "Thanks, we have noted your request about Brackwater Display Web.")),
        say("Sent Hana a reply."),
      ],
    },
  },
];
