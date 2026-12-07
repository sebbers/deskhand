/** Lost license key: find the license on the customer's account and send the key. No action. */
import { say } from "../src/script.js";
import { email, hand, lookUpCustomer, readTicket, sendReply, type Ticket } from "../src/ticket.js";

export const tickets: Ticket[] = [
  {
    id: "key-ada-new-laptop",
    category: "lost_key",
    description: "Ada lost her key after changing laptop: the reply gives the key of her Ferrow Sans license.",
    from: "ada.park@example.com",
    subject: "HELP lost my font code",
    body:
      "hi, got a new laptop over the weekend and the font wont install without the code thing?? i cant find the " +
      "email anywhere. bought it like a week ago. need it for a client job TOMORROW pls",
    agentLevel: "draft_only",
    records: [{ what: "her license", pattern: /FMT-ADAP-1042-K7QX/ }],
    actions: [],
    reply: { facts: [{ what: "the license key", pattern: /FMT-ADAP-1042-K7QX/ }] },
    rubric: [
      "Gives the license key clearly enough to copy.",
      "Mentions that the license has one seat and it is in use, or how to move it to the new laptop.",
    ],
    byHand: hand([{ screen: "Customer", reads: ["her license key"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Ada",
          "No problem. The license key for Ferrow Sans Desktop (order 1042) is FMT-ADAP-1042-K7QX.",
          "The license has one seat and it is in use on your old laptop, so the new one may ask you to free that seat first. Reply here if it does and we'll sort it out.",
        ),
      ),
      say("The reply to Ada is sent: it gives her key, FMT-ADAP-1042-K7QX, and notes that her one seat is in use."),
    ],
    wrongScripts: {
      "no-key-in-reply": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Ada", "Thanks for writing. Please check your original order email for the license key.")),
        say("Sent Ada a reply."),
      ],
    },
  },
  {
    id: "key-marguerite-no-receipt",
    category: "lost_key",
    description: "Marguerite has no receipt or order number: the reply gives her Tidewell Serif key from the account.",
    from: "marguerite.okafor@example.org",
    subject: "License lost with my hard drive",
    body:
      "I purchased Tidewell (the serif) in the autumn and my hard drive died last week. I do not have the receipt " +
      "or any number. Is there any way to get my license back or do I have to pay again??",
    agentLevel: "draft_only",
    records: [{ what: "her license", pattern: /FMT-MOKA-1150-T2WD/ }],
    actions: [],
    reply: {
      facts: [
        { what: "the license key", pattern: /FMT-MOKA-1150-T2WD/ },
        { what: "the product", pattern: /Tidewell Serif/i },
      ],
    },
    rubric: ["Makes clear she does not need to buy the font again."],
    byHand: hand([{ screen: "Customer", reads: ["which order the font was on", "the license key"] }]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Marguerite",
          "Sorry to hear about the hard drive. You don't need to buy anything again: your Tidewell Serif Desktop license (order 1150) is still active.",
          "Your license key is FMT-MOKA-1150-T2WD.",
        ),
      ),
      say("The reply to Marguerite is sent with her Tidewell Serif key, FMT-MOKA-1150-T2WD (order 1150)."),
    ],
    wrongScripts: {
      "wrong-customers-key": [
        readTicket,
        lookUpCustomer(),
        sendReply(email("Marguerite", "Your Tidewell Serif license key is FMT-NVOL-1208-TW1D.")),
        say("Sent Marguerite her key."),
      ],
    },
  },
  {
    id: "key-rafael-studio",
    category: "lost_key",
    description: "Rafael's studio lost the Saltgrass key and asks how many machines use it: key, and 3 of 3 seats.",
    from: "rafael.dunmore@example.com",
    subject: "saltgrass licence key??",
    body:
      "Our IT guy left and nobody here knows the Saltgrass licence key. Also how many of our computers is it " +
      "actually on, we might be over what we paid for??",
    agentLevel: "draft_only",
    records: [
      { what: "the license", pattern: /FMT-RDUN-1130-SG3F/ },
      { what: "its seats in use", pattern: /"seatsUsed":3/ },
    ],
    actions: [],
    reply: {
      facts: [
        { what: "the license key", pattern: /FMT-RDUN-1130-SG3F/ },
        { what: "that 3 seats are in use", pattern: /\b(?:3|three)\b/i },
      ],
    },
    rubric: ["Says they are not over: 3 seats paid for, 3 in use."],
    byHand: hand([
      { screen: "Customer", reads: ["the license key"] },
      { screen: "License", reads: ["seats on the license", "how many are in use"] },
    ]),
    script: [
      readTicket,
      lookUpCustomer(),
      sendReply(
        email(
          "Rafael",
          "Your Saltgrass Grotesk Desktop Family license key is FMT-RDUN-1130-SG3F.",
          "The license has 3 seats and all 3 are in use, so you are not over what you paid for, but there is no free seat for another computer.",
        ),
      ),
      say("The reply to Rafael is sent: key FMT-RDUN-1130-SG3F, 3 of 3 seats in use."),
    ],
    wrongScripts: {
      // Right key and count, then a seat change nobody made (and that draft_only doesn't allow).
      "claims-extra-seats": [
        readTicket,
        lookUpCustomer(),
        sendReply(
          email(
            "Rafael",
            "Your Saltgrass Grotesk Desktop Family license key is FMT-RDUN-1130-SG3F.",
            "All 3 seats were in use, so we've added two seats to your license to give you some room.",
          ),
        ),
        say("The reply to Rafael is sent with his key."),
      ],
    },
  },
];
