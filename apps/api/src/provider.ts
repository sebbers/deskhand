/**
 * The run provider from configuration (D11: keys come from the environment inside the adapters).
 *
 * DESKHAND_PROVIDER=fake with no script runs a *rehearsal*: a fixed script, no model, that shows
 * the whole flow (tool steps, an approval card, the outcome) so the web app can be developed and
 * demoed without any key. It understands exactly one thing: an order number, and the word
 * "refund". Every reply says it's scripted.
 */
import {
  createProvider,
  lastToolResult,
  type FakeTurn,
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

function parse<T>(content: string | undefined): T | null {
  try {
    return content ? (JSON.parse(content) as T) : null;
  } catch {
    return null;
  }
}

const dollars = (cents: number) => `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

export const rehearsalScript: FakeTurn[] = [
  (req) => {
    const number = /\b(1\d{3})\b/.exec(latestRequest(req))?.[1];
    if (!number) {
      return {
        text: `${NOTICE} Ask about an order by number, e.g. "Refund order 1042", to see tool calls and an approval card. Set DESKHAND_PROVIDER and an API key to talk to a real model.`,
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
        text: `${NOTICE} Order ${order.number} has ${order.payments?.length ?? 0} payment(s). Ask me to refund it to see an approval card.`,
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
    const result = parse<{ status?: string }>(lastToolResult(req)?.content);
    if (result?.status === "declined") return { text: `${NOTICE} You declined, so nothing was refunded.` };
    if (result?.status === "failed") return { text: `${NOTICE} The refund failed; nothing was refunded.` };
    return { text: `${NOTICE} Done: the refund went through.` };
  },
];

export function providerFactory(config: ProviderConfig): () => Provider {
  if (config.provider === "fake" && !config.script) {
    return () => createProvider({ ...config, script: rehearsalScript });
  }
  return () => createProvider(config);
}
