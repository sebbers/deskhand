/**
 * A tool call in plain words, for the assistant column: "Looked up order 1214", not "get_order".
 * The tool's name, its kind and its timing stay on the line under it, and the trace page keeps
 * the full detail. Pure: tests in test/describeStep.test.ts.
 */
import { formatCents, humanize } from "../lib/format";

type Step = {
  name: string;
  /** A guarded tool that is still "running" has done its part and is waiting for a person. */
  toolKind?: string;
  input: unknown;
  status: "running" | "ok" | "error";
  result?: unknown;
  error?: { code: string; message: string };
};

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** [while it runs, once it is done]. Guarded tools only propose: a person decides. */
const WORDS: Record<string, [string, string]> = {
  get_support_message: ["Reading the message", "Read the message"],
  list_support_messages: ["Looking through the inbox", "Looked through the inbox"],
  find_customers: ["Looking for the customer", "Looked for the customer"],
  get_customer: ["Looking up the customer", "Looked up the customer"],
  get_order: ["Looking up the order", "Looked up the order"],
  list_orders: ["Looking through orders", "Looked through orders"],
  get_license: ["Looking up the license", "Looked up the license"],
  get_subscription: ["Looking up the subscription", "Looked up the subscription"],
  add_note: ["Adding a note", "Added a note"],
  resend_receipt: ["Resending the receipt", "Resent the receipt"],
  reply_to_customer: ["Writing a draft", "Wrote a draft"],
  refund_payment: ["Proposing a refund", "Proposed a refund"],
  cancel_subscription: ["Proposing to cancel a subscription", "Proposed cancelling a subscription"],
  change_seats: ["Proposing a seat change", "Proposed a seat change"],
  revoke_license: ["Proposing to revoke a license", "Proposed revoking a license"],
  deactivate_activation: ["Proposing to remove a device", "Proposed removing a device"],
  issue_credit: ["Proposing a credit", "Proposed a credit"],
};

/** The line a person reads. */
export function stepTitle(step: Step): string {
  const input = rec(step.input);
  const result = rec(step.result);
  const order = num(input.orderNumber) ?? num(result.number);
  const name = str(result.name) ?? str(rec(result.customer).name);
  const done = step.status !== "running" || step.toolKind === "guarded";
  let words = WORDS[step.name]?.[done ? 1 : 0] ?? humanize(step.name);
  if (step.name === "get_order" && order !== null) words = `${done ? "Looked up" : "Looking up"} order ${order}`;
  if (step.name === "get_customer" && name && done) words = `Looked up ${name}`;
  if (step.name === "find_customers" && str(input.query))
    words = `${done ? "Looked for" : "Looking for"} “${str(input.query)}”`;
  if (step.status === "error") return `Not done: ${words.charAt(0).toLowerCase()}${words.slice(1)}`;
  return done ? words : `${words}…`;
}

/** A short second line saying what came of it, when the result or the error has something to say. */
export function stepNote(step: Step, toolKind: string): string | null {
  if (step.status === "error") {
    return step.error?.code === "agent_level"
      ? "Off at this store's agent level."
      : (step.error?.message ?? "It failed.");
  }
  if (toolKind === "guarded") {
    if (step.status === "running") return "Stopped here. This needs a person.";
    const status = str(rec(step.result).status);
    return status === "declined" ? "Declined. Nothing was done." : null;
  }
  if (step.status !== "ok") return null;
  const r = rec(step.result);
  if (step.name === "get_order") {
    const payments = Array.isArray(r.payments) ? r.payments.length : null;
    if (
      r.duplicateCharge === true &&
      r.duplicateChargeRefunded !== true &&
      payments !== null &&
      num(r.paidTotalCents) !== null
    )
      return `${payments} payments, ${formatCents(num(r.paidTotalCents)!)} paid for a ${formatCents(num(r.totalCents) ?? 0)} order`;
    if (num(r.totalCents) !== null) return `Total ${formatCents(num(r.totalCents)!)}`;
  }
  if (step.name === "get_customer") {
    const orders = Array.isArray(r.orders) ? r.orders : rec(r.orders).items;
    if (Array.isArray(orders)) return `${orders.length} ${orders.length === 1 ? "order" : "orders"} on file`;
  }
  if (step.name === "find_customers" && Array.isArray(r.items))
    return `${r.items.length} ${r.items.length === 1 ? "match" : "matches"}`;
  return null;
}
