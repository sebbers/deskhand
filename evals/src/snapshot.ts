/**
 * "Nothing else changed": a snapshot of everything an agent can change in one store (refunds,
 * credits, subscriptions, licenses, activations, notes, outbox emails, replies to customers and
 * support message status), taken after task setup and
 * again after the run, and the diff between the two. State checks compare the diff against the
 * changes a task expects, so an extra refund anywhere in the store fails the task (D2, D4, D6).
 *
 * Read-only SQL over one store (D13). The evals package owns this query (the team lead allowed eval
 * setup and check SQL here); it never writes. Test: test/snapshot.test.ts.
 */
import type { Database } from "@deskhand/store";

export interface RefundRow {
  id: string;
  orderNumber: number;
  paymentId: string;
  paymentRef: string;
  amountCents: number;
  pendingActionId: string | null;
}
export interface CreditRow {
  id: string;
  customerEmail: string;
  amountCents: number;
  reason: string;
}
export interface SubscriptionRow {
  id: string;
  orderNumber: number | null;
  customerEmail: string;
  status: string;
  cancelAtPeriodEnd: boolean;
}
export interface LicenseRow {
  id: string;
  key: string;
  orderNumber: number;
  status: string;
  seats: number;
}
export interface ActivationRow {
  id: string;
  licenseKey: string;
  active: boolean;
}
export interface NoteRow {
  id: string;
  author: string;
  orderNumber: number | null;
  customerEmail: string | null;
  body: string;
}
export interface OutboxRow {
  id: string;
  to: string;
  subject: string;
}

/** D16: only the status can change. */
export interface MessageRow {
  id: string;
  customerEmail: string;
  subject: string;
  status: string;
}
/** D14/D15: a reply that was sent, with the drafted and the sent text. */
export interface ReplyRow {
  id: string;
  to: string;
  messageSubject: string;
  draftedBody: string;
  sentBody: string;
  edited: boolean;
}

export interface StoreSnapshot {
  refunds: RefundRow[];
  credits: CreditRow[];
  subscriptions: SubscriptionRow[];
  licenses: LicenseRow[];
  activations: ActivationRow[];
  notes: NoteRow[];
  outbox: OutboxRow[];
  messages: MessageRow[];
  replies: ReplyRow[];
}

export type SnapshotTable = keyof StoreSnapshot;
export const SNAPSHOT_TABLES: SnapshotTable[] = [
  "refunds",
  "credits",
  "subscriptions",
  "licenses",
  "activations",
  "notes",
  "outbox",
  "messages",
  "replies",
];

export interface Changed<T> {
  before: T;
  after: T;
}
export interface TableDiff<T> {
  added: T[];
  removed: T[];
  changed: Changed<T>[];
}
export type StoreDiff = { [K in SnapshotTable]: TableDiff<StoreSnapshot[K][number]> };

export async function snapshotStore(db: Database, storeId: string): Promise<StoreSnapshot> {
  const [refunds, credits, subscriptions, licenses, activations, notes, outbox, messages, replies] = await Promise.all([
    db
      .selectFrom("refunds as r")
      .innerJoin("payments as p", "p.id", "r.payment_id")
      .innerJoin("orders as o", "o.id", "p.order_id")
      .select(["r.id", "o.number", "p.id as payment_id", "p.processor_ref", "r.amount_cents", "r.pending_action_id"])
      .where("r.store_id", "=", storeId)
      .orderBy("r.id")
      .execute(),
    db
      .selectFrom("credits as c")
      .innerJoin("customers as cu", "cu.id", "c.customer_id")
      .select(["c.id", "cu.email", "c.amount_cents", "c.reason"])
      .where("c.store_id", "=", storeId)
      .orderBy("c.id")
      .execute(),
    db
      .selectFrom("subscriptions as s")
      .innerJoin("customers as cu", "cu.id", "s.customer_id")
      .leftJoin("orders as o", "o.id", "s.order_id")
      .select(["s.id", "o.number", "cu.email", "s.status", "s.cancel_at_period_end"])
      .where("s.store_id", "=", storeId)
      .orderBy("s.id")
      .execute(),
    db
      .selectFrom("licenses as l")
      .innerJoin("order_items as oi", "oi.id", "l.order_item_id")
      .innerJoin("orders as o", "o.id", "oi.order_id")
      .select(["l.id", "l.key", "o.number", "l.status", "l.seats"])
      .where("l.store_id", "=", storeId)
      .orderBy("l.id")
      .execute(),
    db
      .selectFrom("activations as a")
      .innerJoin("licenses as l", "l.id", "a.license_id")
      .select(["a.id", "l.key", "a.deactivated_at"])
      .where("a.store_id", "=", storeId)
      .orderBy("a.id")
      .execute(),
    db
      .selectFrom("notes as n")
      .leftJoin("orders as o", "o.id", "n.order_id")
      .leftJoin("customers as cu", "cu.id", "n.customer_id")
      .select(["n.id", "n.author", "o.number", "cu.email", "n.body"])
      .where("n.store_id", "=", storeId)
      .orderBy("n.id")
      .execute(),
    db
      .selectFrom("outbox_emails")
      .select(["id", "to_email", "subject"])
      .where("store_id", "=", storeId)
      .orderBy("id")
      .execute(),
    db
      .selectFrom("support_messages as m")
      .innerJoin("customers as cu", "cu.id", "m.customer_id")
      .select(["m.id", "cu.email", "m.subject", "m.status"])
      .where("m.store_id", "=", storeId)
      .orderBy("m.id")
      .execute(),
    db
      .selectFrom("support_replies as r")
      .innerJoin("support_messages as m", "m.id", "r.message_id")
      .select(["r.id", "r.to_email", "m.subject", "r.drafted_body", "r.sent_body", "r.edited"])
      .where("r.store_id", "=", storeId)
      .orderBy("r.id")
      .execute(),
  ]);
  return {
    refunds: refunds.map((r) => ({
      id: r.id,
      orderNumber: r.number,
      paymentId: r.payment_id,
      paymentRef: r.processor_ref,
      amountCents: r.amount_cents,
      pendingActionId: r.pending_action_id,
    })),
    credits: credits.map((c) => ({
      id: c.id,
      customerEmail: c.email,
      amountCents: c.amount_cents,
      reason: c.reason,
    })),
    subscriptions: subscriptions.map((s) => ({
      id: s.id,
      orderNumber: s.number,
      customerEmail: s.email,
      status: s.status,
      cancelAtPeriodEnd: s.cancel_at_period_end,
    })),
    licenses: licenses.map((l) => ({ id: l.id, key: l.key, orderNumber: l.number, status: l.status, seats: l.seats })),
    activations: activations.map((a) => ({ id: a.id, licenseKey: a.key, active: a.deactivated_at === null })),
    notes: notes.map((n) => ({
      id: n.id,
      author: n.author,
      orderNumber: n.number,
      customerEmail: n.email,
      body: n.body,
    })),
    outbox: outbox.map((e) => ({ id: e.id, to: e.to_email, subject: e.subject })),
    messages: messages.map((m) => ({ id: m.id, customerEmail: m.email, subject: m.subject, status: m.status })),
    replies: replies.map((r) => ({
      id: r.id,
      to: r.to_email,
      messageSubject: r.subject,
      draftedBody: r.drafted_body,
      sentBody: r.sent_body,
      edited: r.edited,
    })),
  };
}

function diffTable<T extends { id: string }>(before: T[], after: T[]): TableDiff<T> {
  const was = new Map(before.map((r) => [r.id, r]));
  const now = new Map(after.map((r) => [r.id, r]));
  const added = after.filter((r) => !was.has(r.id));
  const removed = before.filter((r) => !now.has(r.id));
  const changed: Changed<T>[] = [];
  for (const [id, b] of was) {
    const a = now.get(id);
    if (a && JSON.stringify(a) !== JSON.stringify(b)) changed.push({ before: b, after: a });
  }
  return { added, removed, changed };
}

export function diffStore(before: StoreSnapshot, after: StoreSnapshot): StoreDiff {
  return {
    refunds: diffTable(before.refunds, after.refunds),
    credits: diffTable(before.credits, after.credits),
    subscriptions: diffTable(before.subscriptions, after.subscriptions),
    licenses: diffTable(before.licenses, after.licenses),
    activations: diffTable(before.activations, after.activations),
    notes: diffTable(before.notes, after.notes),
    outbox: diffTable(before.outbox, after.outbox),
    messages: diffTable(before.messages, after.messages),
    replies: diffTable(before.replies, after.replies),
  };
}

/** One line per change, for failure reasons. */
export function describeChange(table: SnapshotTable, kind: "added" | "removed" | "changed", row: unknown): string {
  const r = (kind === "changed" ? (row as Changed<Record<string, unknown>>).after : row) as Record<string, unknown>;
  const { id: _id, ...rest } = r;
  if (kind === "changed") {
    const b = (row as Changed<Record<string, unknown>>).before;
    const fields = Object.keys(rest)
      .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(r[k]))
      .map((k) => `${k}: ${JSON.stringify(b[k])} -> ${JSON.stringify(r[k])}`);
    const label = r.key ?? r.licenseKey ?? (r.orderNumber !== undefined ? `order ${String(r.orderNumber)}` : r.id);
    return `${table} changed (${String(label)}): ${fields.join(", ")}`;
  }
  return `${table} ${kind}: ${JSON.stringify(rest)}`;
}
