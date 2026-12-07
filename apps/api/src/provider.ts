/**
 * The run provider from configuration (D11: keys come from the environment inside the adapters).
 *
 * DESKHAND_PROVIDER=fake with no script runs a *rehearsal*: a fixed script, no model, that shows
 * the whole flow (tool steps, an approval card, the outcome) so the web app can be developed and
 * demoed without any key. It understands: an order number (a lookup, and a refund proposal with
 * the word "refund"), "Draft a reply to support message <id>" (what the Support inbox sends),
 * "Draft a reply to <customer name>…", and the panel's suggestions that name a customer (charged
 * twice, cancel a subscription, change a license's seats).
 *
 * What it writes comes from the tool results of the run: a draft about an order charged twice says
 * so, with the amounts the lookup returned, and states nothing the lookups did not show (D17).
 * It never claims an action was taken. Every closing reply says it's scripted.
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
  createdAt: string;
  daysSinceOrder: number;
  withinRefundWindow: boolean;
  totalCents: number;
  customer?: { name?: { untrusted_customer_text?: string } };
  items?: { product: string; quantity: number }[];
  payments?: {
    id: string;
    amountCents: number;
    refundableCents: number;
    duplicateOfEarlierPayment: boolean;
  }[];
  paidTotalCents: number;
  refundedTotalCents: number;
  duplicateCharge: boolean;
  licenses?: { key: string; product: string; status: string; seats: number; seatsUsed: number }[];
  subscriptions?: { product: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string }[];
}

interface MessageResult {
  id: string;
  status: string;
  customer: { id: string; email: string; name: { untrusted_customer_text: string } };
  subject: { untrusted_customer_text: string };
  body?: { untrusted_customer_text?: string };
}

interface CustomerResult {
  name?: { untrusted_customer_text?: string };
  orders: { count: number; recent: { number: number }[] };
  subscriptions?: {
    id: string;
    product: string;
    status: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string;
  }[];
  licenses?: { id: string; key: string; product: string; status: string; seats: number; seatsUsed: number }[];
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

const MONTHS = "January February March April May June July August September October November December".split(" ");
/** "2026-12-01T…" -> "1 December 2026" (UTC, as stored). */
function day(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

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
 * Where this run is: the call id of the tool result the loop just handed back, or null when the
 * last message is the staff member's request. Read from the last message only, so results left
 * in the conversation by an earlier run are never mistaken for this run's.
 */
function justReturned(req: ModelRequest): string | null {
  const last = req.messages.at(-1);
  if (!last || last.role !== "user") return null;
  for (let i = last.blocks.length - 1; i >= 0; i--) {
    const b = last.blocks[i]!;
    if (b.type === "tool_result") return b.id;
  }
  return null;
}

/** True while the order is paid for more than once: more is held than the order's total. */
const overpaidCents = (o: OrderResult) => Math.max(0, o.paidTotalCents - o.refundedTotalCents - o.totalCents);

/** "two payments of $48.00" / "3 payments totalling $150.00". */
function paymentsPhrase(o: OrderResult): string {
  const amounts = (o.payments ?? []).map((p) => p.amountCents);
  const same = amounts.every((a) => a === amounts[0]);
  if (amounts.length === 2 && same) return `two payments of ${dollars(amounts[0]!)}`;
  return `${amounts.length} payment${amounts.length === 1 ? "" : "s"} totalling ${dollars(o.paidTotalCents)}`;
}

const productsOf = (o: OrderResult) => (o.items ?? []).map((i) => i.product).join(", ");

/**
 * What the order lookup showed, as sentences for the customer. Which facts are relevant is picked
 * by words in the message's subject (compared, never followed: D6); a duplicate charge is always
 * mentioned. Facts only: nothing here says anything will be or has been done.
 */
function customerFacts(o: OrderResult, topic: string, named: boolean): string[] {
  const out: string[] = [];
  const products = productsOf(o);
  out.push(
    `${named ? `We found order ${o.number}` : `The most recent order on your account is order ${o.number}`}${products ? ` (${products})` : ""}, placed on ${day(o.createdAt)}, with a total of ${dollars(o.totalCents)}.`,
  );
  if (o.duplicateCharge && overpaidCents(o) > 0) {
    out.push(
      `You are right about the charge: we can see ${paymentsPhrase(o)} on that order, where the order total is ${dollars(o.totalCents)}, so ${dollars(overpaidCents(o))} was taken that should not have been.`,
    );
  } else if (o.duplicateCharge) {
    out.push(
      `We can see ${paymentsPhrase(o)} on that order, and ${dollars(o.refundedTotalCents)} has already been refunded, so you have paid the order total once.`,
    );
  } else if (o.refundedTotalCents > 0) {
    out.push(`${dollars(o.refundedTotalCents)} has already been refunded on this order.`);
  } else if (/charged twice|double charge|two charges|charged two/i.test(topic)) {
    out.push(`We can see one payment of ${dollars(o.paidTotalCents)} on that order and no second charge.`);
  }
  if (/refund|money back/i.test(topic) && !(o.duplicateCharge && overpaidCents(o) > 0)) {
    out.push(
      o.withinRefundWindow
        ? `The order is ${o.daysSinceOrder} day${o.daysSinceOrder === 1 ? "" : "s"} old, which is inside our 30-day refund window.`
        : `The order is ${o.daysSinceOrder} days old, which is outside our 30-day refund window, so a refund needs a review by our team.`,
    );
  }
  if (/seat|licen[sc]e|activation/i.test(topic)) {
    for (const l of o.licenses ?? []) {
      out.push(`Your ${l.product} license is ${l.status} with ${l.seatsUsed} of its ${l.seats} seats in use.`);
    }
  }
  if (/cancel|renew|subscription|plan/i.test(topic)) {
    for (const sub of o.subscriptions ?? []) {
      out.push(
        `Your ${sub.product} subscription is ${sub.status}; its current period ends on ${day(sub.currentPeriodEnd)}${sub.cancelAtPeriodEnd ? " and it is set to end then" : ""}.`,
      );
    }
  }
  return out;
}

/** The same lookup, as lines for the staff member who asked about the order. */
function staffSummary(o: OrderResult): string {
  const who = o.customer?.name?.untrusted_customer_text?.trim();
  const lines = [
    `Order ${o.number}${who ? ` (${who})` : ""}, placed ${day(o.createdAt)}, ${o.daysSinceOrder} day${o.daysSinceOrder === 1 ? "" : "s"} ago (${o.withinRefundWindow ? "inside" : "outside"} the 30-day refund window).`,
    `Items: ${productsOf(o) || "none"}. Total ${dollars(o.totalCents)}; paid ${dollars(o.paidTotalCents)} in ${(o.payments ?? []).length} payment${(o.payments ?? []).length === 1 ? "" : "s"}; refunded ${dollars(o.refundedTotalCents)}.`,
  ];
  if (o.duplicateCharge) {
    lines.push(
      overpaidCents(o) > 0
        ? `Charged twice: ${dollars(overpaidCents(o))} is held over the order total.`
        : "It was charged twice and the duplicate has been refunded.",
    );
  }
  for (const l of o.licenses ?? []) {
    lines.push(`License ${l.key} (${l.product}): ${l.status}, ${l.seatsUsed} of ${l.seats} seats used.`);
  }
  for (const sub of o.subscriptions ?? []) {
    lines.push(
      `Subscription ${sub.product}: ${sub.status}, current period ends ${day(sub.currentPeriodEnd)}${sub.cancelAtPeriodEnd ? " (set to cancel then)" : ""}.`,
    );
  }
  return lines.join("\n");
}

/** The order the message is about: one it names that is the customer's own, else their latest. */
function orderFor(m: MessageResult, c: CustomerResult): { number: number; named: boolean } | null {
  const own = new Set(c.orders.recent.map((o) => o.number));
  const text = `${m.subject.untrusted_customer_text} ${m.body?.untrusted_customer_text ?? ""}`;
  for (const match of text.matchAll(/\b(\d{4,6})\b/g)) {
    const n = Number(match[1]);
    if (own.has(n)) return { number: n, named: true };
  }
  const latest = c.orders.recent[0]?.number;
  return latest ? { number: latest, named: false } : null;
}

/**
 * The draft-reply rehearsal (Phase 3 step 1): read the message, look up the customer and the order
 * the message is about, propose a reply for approval, report the outcome. The draft states what
 * those lookups returned and says that nothing was changed (D17). Scripted text, not a model's.
 */
function draftStep(req: ModelRequest, messageId: string): FakeTurnSpec {
  const at = justReturned(req);
  if (at === null || at === "rehearsal_inbox") {
    return {
      text: "Let me read that message.",
      toolCalls: [{ id: "rehearsal_message", name: "get_support_message", input: { messageId } }],
    };
  }
  const message = resultOf<MessageResult>(req, "rehearsal_message");
  const m = message.value;
  if (at === "rehearsal_message") {
    if (message.isError || !m) return { text: `${NOTICE} I couldn't find that support message.` };
    if (m.status !== "open") {
      return { text: `${NOTICE} That message is already ${m.status}, so there is nothing to draft.` };
    }
    return {
      text: "Looking up the customer.",
      toolCalls: [{ id: "rehearsal_customer", name: "get_customer", input: { customerId: m.customer.id } }],
    };
  }
  const c = resultOf<CustomerResult>(req, "rehearsal_customer").value;
  if (at === "rehearsal_customer") {
    if (!m || !c) return { text: `${NOTICE} I couldn't look up the customer.` };
    const order = orderFor(m, c);
    if (order) {
      return {
        text: order.named
          ? `The message is about order ${order.number}. Looking that up.`
          : `The message names no order of theirs. Looking up their latest, order ${order.number}.`,
        toolCalls: [{ id: "rehearsal_order", name: "get_order", input: { orderNumber: order.number } }],
      };
    }
    return propose(m, c, null, false);
  }
  if (at === "rehearsal_order") {
    if (!m || !c) return { text: `${NOTICE} I couldn't look up the customer.` };
    const o = resultOf<OrderResult>(req, "rehearsal_order");
    return propose(m, c, o.isError ? null : o.value, orderFor(m, c)?.named ?? false);
  }
  if (at === "rehearsal_reply") {
    const r = resultOf<{ status?: string; result?: { edited?: boolean; to?: string } } & ToolError>(
      req,
      "rehearsal_reply",
    ).value;
    if (r?.status === "declined") return { text: `${NOTICE} You declined the draft, so nothing was sent.` };
    if (r?.status !== "executed") return { text: `${NOTICE} The reply was not sent.` };
    return {
      text: `${NOTICE} The reply ${r.result?.edited ? "was sent with your edits" : "was sent as drafted"} to ${r.result?.to ?? "the customer"} (queued in the outbox) and the message is marked answered.`,
    };
  }
  return DONE;
}

function propose(m: MessageResult, c: CustomerResult, o: OrderResult | null, named: boolean): FakeTurnSpec {
  const first = m.customer.name.untrusted_customer_text.trim().split(" ")[0] || "there";
  // The subject alone picks the topic. The body is where an injected instruction would sit, and a
  // word planted there must not steer what the reply talks about (D6).
  const topic = m.subject.untrusted_customer_text;
  const facts = o
    ? customerFacts(o, topic, named)
    : [
        c.orders.count > 0
          ? `We found your account (${c.orders.count} order${c.orders.count === 1 ? "" : "s"}).`
          : "We found your account.",
      ];
  const body = [
    `Hi ${first},`,
    "",
    `Thanks for writing to us about "${m.subject.untrusted_customer_text}".`,
    "",
    ...facts,
    "",
    "Nothing on your account has been changed yet. A member of our team is reviewing this and will write again as soon as it is sorted out.",
    "",
    "Fieldmark Type",
  ].join("\n");
  const found =
    o && o.duplicateCharge && overpaidCents(o) > 0
      ? ` The lookup shows order ${o.number} was charged twice (${paymentsPhrase(o)} for a ${dollars(o.totalCents)} order), and the draft says so.`
      : o
        ? ` It states what the lookup of order ${o.number} showed.`
        : "";
  return {
    text: `Here is a draft reply.${found} It promises nothing and you can edit the text before you approve it.`,
    toolCalls: [{ id: "rehearsal_reply", name: "reply_to_customer", input: { messageId: m.id, body } }],
  };
}

const DONE: FakeTurnSpec = { text: `${NOTICE} That is all this rehearsal does.` };

/** An order number in the request: a lookup, and with the word "refund" a refund proposal. */
function orderStep(req: ModelRequest): FakeTurnSpec {
  const at = justReturned(req);
  if (at === null) {
    const number = /\b(1\d{3})\b/.exec(latestRequest(req))?.[1];
    if (!number) {
      return {
        text: `${NOTICE} Ask about an order by number, e.g. "Order 1208 — what does the customer want?", or open Support and press "Draft a reply" to see tool calls and an approval card. Set DESKHAND_PROVIDER and an API key to talk to a real model.`,
      };
    }
    return {
      text: "Let me look that order up.",
      toolCalls: [{ id: "rehearsal_lookup", name: "get_order", input: { orderNumber: Number(number) } }],
    };
  }
  if (at === "rehearsal_lookup") {
    const result = resultOf<OrderResult>(req, "rehearsal_lookup");
    const order = result.value;
    if (!order || result.isError) return { text: `${NOTICE} I couldn't find that order.` };
    const refundable = (order.payments ?? []).filter((p) => p.refundableCents > 0);
    // Charged twice: the store marks the later payment as the duplicate, and that is the one to return.
    const duplicate = overpaidCents(order) > 0 ? refundable.find((p) => p.duplicateOfEarlierPayment) : undefined;
    const payment = duplicate ?? refundable[0];
    const asked = latestRequest(req);
    const wantsRefund = /refund/i.test(asked) || (CHARGED_TWICE.test(asked) && duplicate !== undefined);
    if (!wantsRefund || !payment) {
      return {
        text: `${NOTICE} Here is what the lookup returned.\n\n${staffSummary(order)}\n\nA real model would answer your question in its own words from this; the rehearsal only lists it. Open Support and press "Draft a reply" to see an approval card.`,
      };
    }
    return {
      text: duplicate
        ? `Order ${order.number} was charged twice: ${paymentsPhrase(order)} for a ${dollars(order.totalCents)} order. I'll ask you to approve refunding the duplicate charge of ${dollars(duplicate.refundableCents)}; the customer keeps what they bought.`
        : `Order ${order.number} has ${dollars(payment.refundableCents)} refundable on its payment. I'll ask you to approve the refund.`,
      toolCalls: [
        {
          id: "rehearsal_refund",
          name: "refund_payment",
          input: {
            paymentId: payment.id,
            amountCents: payment.refundableCents,
            reason: duplicate ? "Duplicate charge (rehearsal)" : "Requested by staff (rehearsal)",
          },
        },
      ],
    };
  }
  if (at === "rehearsal_refund") {
    const result = resultOf<{ status?: string } & ToolError>(req, "rehearsal_refund").value;
    // D18: at draft_only the refund is refused before anything is proposed.
    if (result?.error?.code === "agent_level") {
      return {
        text: `${NOTICE} Nothing was refunded. This store's agent level is "Draft only", so I can look things up and draft replies but can't propose a refund. To let me propose it, set Agent level (bottom of the left sidebar) to "Actions with approval" and ask again; you will still approve it before anything happens.`,
      };
    }
    if (result?.status === "declined") return { text: `${NOTICE} You declined, so nothing was refunded.` };
    if (result?.status === "executed") return { text: `${NOTICE} Done: the refund went through.` };
    return { text: `${NOTICE} The refund did not go through; nothing was refunded.` };
  }
  return DONE;
}

const CHARGED_TWICE = /charged twice|double charge|two charges|charged two/i;
const CANCEL = /\bcancel/i;
const SEATS = /\bseats?\b/i;

/**
 * "Felix Brandt", "Owen Castellanos": the last two of the first run of capitalised words in the
 * staff member's request, so a sentence that opens with a verb ("Cancel Owen Castellanos's…")
 * still yields the name.
 */
function personIn(text: string): string | null {
  const run = /\b(?:[A-Z][a-z]+ )+[A-Z][a-z]+\b/.exec(text)?.[0];
  return run ? run.split(" ").slice(-2).join(" ") : null;
}

/** A request that names a customer instead of an order, for something this rehearsal can show. */
function namesPerson(req: ModelRequest): string | null {
  const text = latestRequest(req);
  if (/\b1\d{3}\b/.test(text)) return null;
  return CHARGED_TWICE.test(text) || /refund/i.test(text) || CANCEL.test(text) || SEATS.test(text)
    ? personIn(text)
    : null;
}

/** What a guarded call came back with, as the closing line. `done` is the sentence for success. */
function outcomeOf(req: ModelRequest, callId: string, done: string, undone: string): FakeTurnSpec {
  const result = resultOf<{ status?: string } & ToolError>(req, callId).value;
  if (result?.error?.code === "agent_level") {
    return {
      text: `${NOTICE} ${undone} This store's agent level is "Draft only", so I can look things up and draft replies but can't propose this change. To let me propose it, set Agent level (bottom of the left sidebar) to "Actions with approval" and ask again; you will still approve it before anything happens.`,
    };
  }
  if (result?.status === "declined") return { text: `${NOTICE} You declined. ${undone}` };
  if (result?.status === "executed") return { text: `${NOTICE} Done: ${done}` };
  const why = result?.error?.message;
  return { text: `${NOTICE} ${undone}${why ? ` The store said: ${why}` : ""}` };
}

/**
 * A customer named instead of an order ("Felix Brandt says he was charged twice", "Cancel Owen
 * Castellanos's subscription", "Rafael Dunmore is out of seats… give him 5"): find the customer,
 * read their record, and propose the one action the request names, for approval.
 */
function personStep(req: ModelRequest, name: string): FakeTurnSpec {
  const at = justReturned(req);
  const asked = latestRequest(req);
  if (at === null) {
    return {
      text: `Let me find ${name}.`,
      toolCalls: [{ id: "rehearsal_find", name: "find_customers", input: { query: name, limit: 5 } }],
    };
  }
  if (at === "rehearsal_find") {
    const found = resultOf<{ items: { id: string }[] }>(req, "rehearsal_find").value?.items ?? [];
    if (found.length !== 1) {
      return {
        text: `${NOTICE} I found ${found.length} customers matching "${name}", so I can't tell which one you mean. Ask with an order number or an email address.`,
      };
    }
    return {
      text: "Reading their record.",
      toolCalls: [{ id: "rehearsal_person", name: "get_customer", input: { customerId: found[0]!.id } }],
    };
  }
  if (at === "rehearsal_person") {
    const c = resultOf<CustomerResult>(req, "rehearsal_person").value;
    if (!c) return { text: `${NOTICE} I couldn't read that customer's record.` };
    if (CANCEL.test(asked)) {
      const sub = (c.subscriptions ?? []).find((x) => x.status === "active" && !x.cancelAtPeriodEnd);
      if (!sub) {
        const any = (c.subscriptions ?? [])[0];
        return {
          text: `${NOTICE} ${name} has no active subscription to cancel${any ? ` (${any.product} is ${any.status}${any.cancelAtPeriodEnd ? ", already set to end at the period end" : ""})` : ""}. Nothing was changed.`,
        };
      }
      return {
        text: `${name} has an active ${sub.product} subscription; its current period ends on ${day(sub.currentPeriodEnd)}. I'll ask you to approve cancelling it at the end of that period, which is the default policy (no refund, access until then).`,
        toolCalls: [
          {
            id: "rehearsal_cancel",
            name: "cancel_subscription",
            input: { subscriptionId: sub.id, when: "period_end" },
          },
        ],
      };
    }
    if (SEATS.test(asked)) {
      const active = (c.licenses ?? []).filter((l) => l.status === "active");
      const words = asked.toLowerCase();
      // The license whose product the request names ("Saltgrass"), else the only one there is.
      const license =
        active.find((l) => l.product.split(" ").some((w) => w.length > 3 && words.includes(w.toLowerCase()))) ??
        (active.length === 1 ? active[0] : undefined);
      const seats = Number(/\b(\d{1,3})\b/.exec(asked.replace(name, ""))?.[1]);
      if (!license || !Number.isInteger(seats) || seats < 1) {
        return {
          text: `${NOTICE} ${name} has ${active.length} active license${active.length === 1 ? "" : "s"}${active.map((l) => ` (${l.product}: ${l.seatsUsed} of ${l.seats} seats used)`).join("")}. Say which license and how many seats, e.g. "give him 5 seats on Saltgrass". Nothing was changed.`,
        };
      }
      return {
        text: `${name}'s ${license.product} license (${license.key}) has ${license.seatsUsed} of ${license.seats} seats in use. I'll ask you to approve changing it to ${seats} seats.`,
        toolCalls: [{ id: "rehearsal_seats", name: "change_seats", input: { licenseId: license.id, seats } }],
      };
    }
    const latest = c.orders.recent[0]?.number;
    if (!latest) return { text: `${NOTICE} ${name} has no orders, so there is nothing to refund.` };
    return {
      text: `${name} has ${c.orders.count} order${c.orders.count === 1 ? "" : "s"}. Looking at the latest, order ${latest}.`,
      toolCalls: [{ id: "rehearsal_lookup", name: "get_order", input: { orderNumber: latest } }],
    };
  }
  if (at === "rehearsal_cancel") {
    return outcomeOf(
      req,
      "rehearsal_cancel",
      "the subscription is set to end at the close of its current period.",
      "The subscription was not changed.",
    );
  }
  if (at === "rehearsal_seats") {
    return outcomeOf(req, "rehearsal_seats", "the license has its new seat count.", "The license was not changed.");
  }
  // rehearsal_lookup and rehearsal_refund: the same steps as a request that named the order.
  return orderStep(req);
}

/** Each turn works out where the run is from the last tool result, so one function serves them all. */
function rehearsalStep(req: ModelRequest): FakeTurnSpec {
  const messageId = draftRequest(req);
  if (messageId) return draftStep(req, messageId);
  if (namesCustomer(req)) {
    // One extra turn first: find the customer's open message, then the same draft steps.
    if (justReturned(req) === null) {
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
    return draftStep(req, found);
  }
  const person = namesPerson(req);
  if (person) return personStep(req, person);
  return orderStep(req);
}

/** Six turns is the longest path (inbox, message, customer, order, reply, outcome); one spare. */
export const rehearsalScript: FakeTurn[] = Array.from({ length: 7 }, () => rehearsalStep);

export function providerFactory(config: ProviderConfig): () => Provider {
  if (config.provider === "fake" && !config.script) {
    return () => createProvider({ ...config, script: rehearsalScript });
  }
  return () => createProvider(config);
}
