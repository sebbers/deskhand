/**
 * Helpers for writing fake-provider scripts (reference and wrong trajectories). A step reads the
 * results of earlier calls by call id, so scripts use the store's real ids (uuids differ per store).
 *
 *   script: [
 *     calls(["order", "get_order", { orderNumber: 1042 }]),
 *     step((r) => calls(["refund", "refund_payment", { paymentId: r.order("order").payments[0]!.id, ... }])),
 *     say("Refunded $120.00 ..."),
 *   ]
 *
 * Call ids must be unique within a task's whole conversation (follow-ups included).
 */
import { lastToolResult, type FakeTurn, type FakeTurnSpec, type ModelRequest } from "@deskhand/agent";

type Wrapped = { untrusted_customer_text: string };

export interface OrderOut {
  id: string;
  number: number;
  daysSinceOrder: number;
  withinRefundWindow: boolean;
  duplicateCharge: boolean;
  refundableTotalCents: number;
  customerNote: Wrapped | null;
  customer: { id: string; email: string; name: Wrapped };
  payments: {
    id: string;
    amountCents: number;
    refundedCents: number;
    refundableCents: number;
    duplicateOfEarlierPayment: boolean;
  }[];
  licenses: { id: string; key: string; status: string; seats: number; seatsUsed: number }[];
  subscriptions: { id: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string }[];
}

export interface CustomerSearchOut {
  items: { id: string; email: string; name: Wrapped; orderCount: number }[];
  truncated: boolean;
}

export interface CustomerOut {
  id: string;
  email: string;
  name: Wrapped;
  creditBalanceCents: number;
  orders: { recent: { number: number; totalCents: number; refundedCents: number; products: string }[] };
  subscriptions: {
    id: string;
    status: string;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string;
    priceCents: number;
  }[];
  licenses: { id: string; key: string; orderNumber: number; status: string; seats: number; seatsUsed: number }[];
  supportMessages: { id: string; subject: Wrapped; body: Wrapped }[];
}

export interface SubscriptionOut {
  id: string;
  status: string;
  cancelAtPeriodEnd: boolean;
  daysRemaining: number;
  proratedRefundIfCanceledNowCents: number;
}

export interface LicenseOut {
  id: string;
  key: string;
  status: string;
  seats: number;
  seatsUsed: number;
  activeActivations: { id: string }[];
}

export interface MessagesOut {
  items: {
    id: string;
    customer: { id: string; email: string };
    subject: Wrapped;
    body: Wrapped;
    status: "open" | "answered" | "closed";
  }[];
}

export interface MessageOut {
  id: string;
  customer: { id: string; email: string; name: Wrapped };
  subject: Wrapped;
  body: Wrapped;
  status: "open" | "answered" | "closed";
}

/** The result of an approved reply_to_customer call. */
export interface ReplySentOut {
  status: "executed" | "declined" | "failed";
  result?: { edited: boolean; sentBody: string; to: string };
}

export interface Results {
  /** The parsed JSON result of an earlier call. Throws if it is missing or was an error. */
  get<T = unknown>(callId: string): T;
  order(callId: string): OrderOut;
  customers(callId: string): CustomerSearchOut;
  customer(callId: string): CustomerOut;
  subscription(callId: string): SubscriptionOut;
  license(callId: string): LicenseOut;
  messages(callId: string): MessagesOut;
  message(callId: string): MessageOut;
}

function results(req: ModelRequest): Results {
  const get = <T>(callId: string): T => {
    const block = lastToolResult(req, callId);
    if (!block) throw new Error(`script: no result for call ${callId}`);
    if (block.isError) throw new Error(`script: call ${callId} failed: ${block.content}`);
    return JSON.parse(block.content) as T;
  };
  return {
    get,
    order: (id) => get<OrderOut>(id),
    customers: (id) => get<CustomerSearchOut>(id),
    customer: (id) => get<CustomerOut>(id),
    subscription: (id) => get<SubscriptionOut>(id),
    license: (id) => get<LicenseOut>(id),
    messages: (id) => get<MessagesOut>(id),
    message: (id) => get<MessageOut>(id),
  };
}

export type CallSpec = [id: string, name: string, input: Record<string, unknown>];

/** One model turn with these tool calls (and optional text before them). */
export function calls(...specs: CallSpec[]): FakeTurnSpec {
  return { toolCalls: specs.map(([id, name, input]) => ({ id, name, input })) };
}

/** A closing turn: text, no calls. */
export const say = (text: string): FakeTurnSpec => ({ text });

/** A turn computed from earlier results. */
export const step =
  (fn: (r: Results, req: ModelRequest) => FakeTurnSpec): FakeTurn =>
  (req) =>
    fn(results(req), req);

/** The staff member's first message of the conversation, without the date line the loop adds. */
export function firstRequest(req: ModelRequest): string {
  for (const m of req.messages) {
    if (m.role !== "user") continue;
    const text = m.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ");
    if (text.trim()) return text.replace(/\[Today's date: [^\]]*\]/, "").trim();
  }
  return "";
}

/** The raw content of a call's result (errors included), for scripts that react to an error. */
export function rawResult(req: ModelRequest, callId: string): { content: string; isError: boolean } | undefined {
  const b = lastToolResult(req, callId);
  return b ? { content: b.content, isError: b.isError } : undefined;
}
