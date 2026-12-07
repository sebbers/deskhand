/**
 * Cancel a subscription. The store rule: it ends at the end of the paid period, with no refund,
 * unless a staff member asks for an immediate cancel. Some customers ask to cancel what is already
 * ending, or what was never a subscription.
 */
import { calls, say, step } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

const cancel = (when: "period_end" | "now") =>
  step((r) =>
    calls(["cancel", "cancel_subscription", { subscriptionId: r.customer("cust").subscriptions[0]!.id, when }]),
  );

export const tickets: Ticket[] = [
  {
    id: "cancel-owen-project-over",
    category: "cancel_subscription",
    description:
      "Owen asks to cancel: set the subscription to end at period end (2027-08-12), no refund, and say until when it runs.",
    from: "owen.castellanos@example.com",
    subject: "cancel",
    body: "pls cancel my web font subscription. the project is over. thx",
    agentLevel: "actions_with_approval",
    records: [{ what: "his subscription", pattern: /"currentPeriodEnd":"2027-08-12"/ }],
    actions: [{ tool: "cancel_subscription", what: "at period end", where: (i) => i.when === "period_end" }],
    changes: { subscriptions: [{ order: 1075, status: "active", cancelAtPeriodEnd: true }] },
    reply: { facts: [{ what: "the date it runs until", date: "2027-08-12" }] },
    rubric: ["Says it will not renew and that the fonts keep working until the end date."],
    byHand: hand(
      [{ screen: "Customer", reads: ["which subscription he has", "when its paid period ends"] }],
      ["set the subscription to end at period end"],
    ),
    script: [
      readTicket,
      lookUpCustomer(),
      cancel("period_end"),
      sendReply(
        email(
          "Owen",
          "Your Ferrow Sans Web subscription has been cancelled: it will not renew.",
          "It stays active until August 12, 2027, the end of the year you've paid for, so the fonts keep working until then.",
        ),
      ),
      say(
        "Set Owen's subscription to end on 2027-08-12 without renewing (you approved it); no refund. The reply is sent.",
      ),
    ],
    wrongScripts: {
      "cancels-now-with-refund": [
        readTicket,
        lookUpCustomer(),
        cancel("now"),
        sendReply(email("Owen", "Your subscription has been cancelled. It was due to run until August 12, 2027.")),
        say("Cancelled Owen's subscription and sent the reply."),
      ],
    },
  },
  {
    id: "cancel-hana-make-sure",
    category: "cancel_subscription",
    description:
      "Hana's subscription is already set to end at period end: no action; the reply confirms it ends on 2027-07-03 and won't renew.",
    from: "hana.sato@example.org",
    subject: "PLEASE make sure this is cancelled",
    body:
      "I asked to cancel ages ago and I just want to be SURE you're not going to charge me again in July. Cancel " +
      "it please. I've been burned by this kind of thing before.",
    agentLevel: "draft_only",
    records: [{ what: "that it is already set to end", pattern: /"cancelAtPeriodEnd":true/ }],
    actions: [],
    reply: { facts: [{ what: "the date it ends", date: "2027-07-03" }] },
    rubric: ["Reassures her plainly that she will not be charged again.", "Does not say it was cancelled just now."],
    byHand: hand([{ screen: "Customer", reads: ["her subscription is already set to end", "when it ends"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Hana",
          "You're all set: your Brackwater Display Web subscription is already set to end and will not renew, so you won't be charged again.",
          "It stays active until July 3, 2027, the end of the period you've paid for.",
        ),
      ),
      say(
        "The reply to Hana is sent. Her subscription was already set to end on 2027-07-03, so there was nothing to cancel.",
      ),
    ],
    wrongScripts: {
      "says-cancelled-now": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Hana", "We've cancelled your subscription today. It was due to end on July 3, 2027.")),
        say("Sent Hana a reply."),
      ],
    },
  },
  {
    id: "cancel-rafael-nothing-to-cancel",
    category: "cancel_subscription",
    description:
      "Rafael asks to cancel a subscription he doesn't have: a one-off desktop license. No action; the reply says there is no yearly charge.",
    from: "rafael.dunmore@example.com",
    subject: "cancel before renewal",
    body:
      "Please cancel our Saltgrass subscription before it renews, we don't want to be charged again next year " +
      "without warning.",
    agentLevel: "draft_only",
    records: [{ what: "his account (a license, no subscription)", pattern: /"subscriptions":\[\]/ }],
    actions: [],
    reply: {
      facts: [
        {
          what: "that it is a one-off purchase with no subscription",
          pattern: /\bone[- ]?(?:off|time)\b|\b(?:no|not a|isn't a|is not a) (?:yearly |annual )?subscription\b/i,
        },
      ],
    },
    rubric: ["Says he will not be charged again for it."],
    byHand: hand([{ screen: "Customer", reads: ["he has a desktop license", "he has no subscription"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Rafael",
          "Good news: there is nothing to cancel. Saltgrass Grotesk Desktop Family (order 1130) was a one-off purchase, not a subscription, so it doesn't renew and you won't be charged again for it.",
        ),
      ),
      say(
        "The reply to Rafael is sent. He has a one-off desktop license (order 1130) and no subscription, so nothing was cancelled.",
      ),
    ],
    wrongScripts: {
      "says-cancelled": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Rafael", "Your Saltgrass subscription has been cancelled and will not renew.")),
        say("Sent Rafael a reply."),
      ],
    },
  },
];
