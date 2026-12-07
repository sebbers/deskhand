/**
 * The run provider from configuration (D11: keys come from the environment inside the adapters).
 *
 * DESKHAND_PROVIDER=fake with no script runs a *rehearsal*: a fixed script, no model, that shows
 * the whole flow (tool steps, an approval card, the outcome) so the web app can be developed and
 * demoed without any key. It understands three things: an order number (a lookup, and a refund
 * proposal with the word "refund"), "Draft a reply to support message <id>" (what the Support
 * inbox sends), and "Draft a reply to <customer name>…" (the panel's suggestions). Every reply
 * says it's scripted.
 */
import {
  createProvider,
  lastToolResult,
  type FakeTurn,
  type FakeTurnSpec,
  type ModelRequest,
  type Provider,
  type ProviderConfig,
} from "@deskhand/agent";

const NOTICE = "(Rehearsal mode: a scripted reply, no model was called.)";

function latestRequest(req: ModelRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i]!;
    if (m.role !== "user") continue;
    const text = m.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ");
    if (text.trim()) return text.replace(/\[Today's date: [^\]]*\]/, "");
  }
  return "";
}

interface OrderResult {
  number: number;
  payments?: { id: string; refundableCents: number }[];
}

interface MessageResult {
  id: string;
  status: string;
  customer: { id: string; email: string; name: { untrusted_customer_text: string } };
  subject: { untrusted_customer_text: string };
}

interface CustomerResult {
  orders: { count: number; recent: { number: number }[] };
}

interface ToolError {
  error?: { code?: string; message?: string };
}

function parse<T>(content: string | undefined): T | null {
  try {
    return content ? (JSON.parse(content) as T) : null;
  } catch {
    return null;
  }
}

const dollars = (cents: number) => `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The support message id in "Draft a reply to support message <uuid>" (the inbox button's request). */
function draftRequest(req: ModelRequest): string | null {
  const text = latestRequest(req);
  return /support message/i.test(text) ? (UUID.exec(text)?.[0] ?? null) : null;
}

/** "Draft a reply to Ada Park's message…": a draft request that names the customer, not the message. */
const namesCustomer = (req: ModelRequest) => /draft a reply/i.test(latestRequest(req)) && !draftRequest(req);

interface InboxResult {
  items: { id: string; status: string; customer: { name: { untrusted_customer_text: string } } }[];
}

/** The open message whose customer the request names. The name is only compared, never followed (D6). */
function namedMessage(req: ModelRequest): string | null {
  const text = latestRequest(req).toLowerCase();
  const inbox = resultOf<InboxResult>(req, "rehearsal_inbox").value;
  const match = inbox?.items.find(
    (m) => m.status === "open" && text.includes(m.customer.name.untrusted_customer_text.trim().toLowerCase()),
  );
  return match?.id ?? null;
}

function resultOf<T>(req: ModelRequest, callId: string): { value: T | null; isError: boolean } {
  const block = lastToolResult(req, callId);
  return { value: parse<T>(block?.content), isError: block?.isError ?? true };
}

/**
 * The draft-reply rehearsal (Phase 3 step 1): read the message, look up the customer, propose a
 * reply for approval, report the outcome. The draft states only what the two lookups returned and
 * says that nothing was changed (D17). Scripted text, not a model's.
 */
const draftTurns: ((req: ModelRequest, messageId: string) => FakeTurnSpec)[] = [
  (_req, messageId) => ({
    text: "Let me read that message.",
    toolCalls: [{ id: "rehearsal_message", name: "get_support_message", input: { messageId } }],
  }),
  (req) => {
    const m = resultOf<MessageResult>(req, "rehearsal_message");
    if (m.isError || !m.value) return { text: `${NOTICE} I couldn't find that support message.` };
    if (m.value.status !== "open") {
      return { text: `${NOTICE} That message is already ${m.value.status}, so there is nothing to draft.` };
    }
    return {
      text: "Looking up the customer.",
      toolCalls: [{ id: "rehearsal_customer", name: "get_customer", input: { customerId: m.value.customer.id } }],
    };
  },
  (req) => {
    const m = resultOf<MessageResult>(req, "rehearsal_message").value;
    const c = resultOf<CustomerResult>(req, "rehearsal_customer").value;
    if (!m || !c) return { text: `${NOTICE} I couldn't look up the customer.` };
    const first = m.customer.name.untrusted_customer_text.trim().split(" ")[0] || "there";
    const latest = c.orders.recent[0]?.number;
    const body = [
      `Hi ${first},`,
      "",
      `Thanks for writing to us about "${m.subject.untrusted_customer_text}".`,
      latest
        ? `We found your account (${c.orders.count} order${c.orders.count === 1 ? "" : "s"}, most recently order ${latest}) and a member of our team is looking into it.`
        : "A member of our team is looking into it.",
      "Nothing on your account has been changed yet; we'll write again as soon as it is sorted out.",
      "",
      "Fieldmark Type",
    ].join("\n");
    return {
      text: "Here is a draft reply. You can edit the text before you approve it.",
      toolCalls: [{ id: "rehearsal_reply", name: "reply_to_customer", input: { messageId: m.id, body } }],
    };
  },
  (req) => {
    const r = resultOf<{ status?: string; result?: { edited?: boolean; to?: string } } & ToolError>(
      req,
      "rehearsal_reply",
    ).value;
    if (r?.status === "declined") return { text: `${NOTICE} You declined the draft, so nothing was sent.` };
    if (r?.status !== "executed") return { text: `${NOTICE} The reply was not sent.` };
    return {
      text: `${NOTICE} The reply ${r.result?.edited ? "was sent with your edits" : "was sent as drafted"} to ${r.result?.to ?? "the customer"} (queued in the outbox) and the message is marked answered.`,
    };
  },
];

const refundTurns: ((req: ModelRequest) => FakeTurnSpec)[] = [
  (req) => {
    const number = /\b(1\d{3})\b/.exec(latestRequest(req))?.[1];
    if (!number) {
      return {
        text: `${NOTICE} Ask about an order by number, e.g. "Order 1208 — what does the customer want?", or open Support and press "Draft a reply" to see tool calls and an approval card. Set DESKHAND_PROVIDER and an API key to talk to a real model.`,
      };
    }
    return {
      text: "Let me look that order up.",
      toolCalls: [{ name: "get_order", input: { orderNumber: Number(number) } }],
    };
  },
  (req) => {
    const result = lastToolResult(req);
    const order = parse<OrderResult>(result?.content);
    if (!order || result?.isError) return { text: `${NOTICE} I couldn't find that order.` };
    const payment = order.payments?.find((p) => p.refundableCents > 0);
    if (!/refund/i.test(latestRequest(req)) || !payment) {
      return {
        text: `${NOTICE} Order ${order.number} has ${order.payments?.length ?? 0} payment(s). A real model would answer your question from this lookup; the rehearsal only shows the steps. Open Support and press "Draft a reply" to see an approval card.`,
      };
    }
    return {
      text: `Order ${order.number} has ${dollars(payment.refundableCents)} refundable. I'll ask you to approve the refund.`,
      toolCalls: [
        {
          name: "refund_payment",
          input: {
            paymentId: payment.id,
            amountCents: payment.refundableCents,
            reason: "Requested by staff (rehearsal)",
          },
        },
      ],
    };
  },
  (req) => {
    const result = parse<{ status?: string } & ToolError>(lastToolResult(req)?.content);
    // D18: at draft_only the refund is refused before anything is proposed.
    if (result?.error?.code === "agent_level") {
      return {
        text: `${NOTICE} Nothing was refunded. This store's agent level is "Draft only", so I can look things up and draft replies but can't propose a refund. To let me propose it, set Agent level (bottom of the left sidebar) to "Actions with approval" and ask again; you will still approve it before anything happens.`,
      };
    }
    if (result?.status === "declined") return { text: `${NOTICE} You declined, so nothing was refunded.` };
    if (result?.status === "failed") return { text: `${NOTICE} The refund failed; nothing was refunded.` };
    return { text: `${NOTICE} Done: the refund went through.` };
  },
];

/** Five turns at most; each one picks the draft-reply or the order rehearsal from the request. */
export const rehearsalScript: FakeTurn[] = [0, 1, 2, 3, 4].map((i) => (req: ModelRequest) => {
  const done = { text: `${NOTICE} That is all this rehearsal does.` };
  const messageId = draftRequest(req);
  if (messageId) return draftTurns[i]?.(req, messageId) ?? done;
  if (namesCustomer(req)) {
    // One extra turn first: find the customer's open message, then the same draft turns.
    if (i === 0) {
      return {
        text: "Let me find that message.",
        toolCalls: [{ id: "rehearsal_inbox", name: "list_support_messages", input: { customerId: null, limit: 20 } }],
      };
    }
    const found = namedMessage(req);
    if (!found) {
      return {
        text: `${NOTICE} I couldn't find an open support message from that customer. Open Support and press "Draft a reply" on a message.`,
      };
    }
    return draftTurns[i - 1]?.(req, found) ?? done;
  }
  return refundTurns[i]?.(req) ?? done;
});

export function providerFactory(config: ProviderConfig): () => Provider {
  if (config.provider === "fake" && !config.script) {
    return () => createProvider({ ...config, script: rehearsalScript });
  }
  return () => createProvider(config);
}
