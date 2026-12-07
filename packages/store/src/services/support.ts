/**
 * The support desk (Phase 3 step 1): message status (D16), replies to customers (D14, D15) and the
 * store's agent level (D18).
 *
 * - A message is `open`, `answered` (who and when) or `closed` without a reply. Only an open
 *   message can be answered or closed, so a message is answered at most once (D16).
 * - reply_to_customer is guarded: previewReply validates and describes it, executeReply runs only
 *   after a person approves. It writes one outbox_emails row (nothing is really sent, as with
 *   receipts), one support_replies row holding both the drafted and the sent text (D15), and marks
 *   the message answered, all in the write's transaction and under its idempotency key (D3).
 * - Customer-written fields (subject, body, name) are returned raw; the agent's tools wrap them
 *   with untrusted() (D6).
 * Tests: packages/store/test/support.test.ts.
 */
import type { Database } from "../database.js";
import { notFound } from "../errors.js";
import type { AgentLevel, SupportMessageStatus } from "../types.js";
import {
  invalid,
  isUuid,
  requireText,
  requireUuid,
  type ServicePreview,
  type StoreCtx,
  type WriteCtx,
} from "./context.js";
import { withIdempotency } from "./idempotency.js";

export const REPLY_MAX_CHARS = 5000;
export const SUPPORT_STATUSES: readonly SupportMessageStatus[] = ["open", "answered", "closed"];
export const AGENT_LEVELS: readonly AgentLevel[] = ["draft_only", "actions_with_approval"];

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const replySubject = (subject: string) => (/^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`);

async function loadMessage(db: Database, storeId: string, messageId: string, lock = false) {
  requireUuid(messageId, "support message");
  let q = db
    .selectFrom("support_messages")
    .innerJoin("customers", "customers.id", "support_messages.customer_id")
    .select([
      "support_messages.id",
      "support_messages.subject",
      "support_messages.body",
      "support_messages.received_at",
      "support_messages.status",
      "support_messages.answered_by",
      "support_messages.answered_at",
      "support_messages.closed_by",
      "support_messages.closed_at",
      "customers.id as customer_id",
      "customers.name as customer_name",
      "customers.email as customer_email",
    ])
    .where("support_messages.store_id", "=", storeId)
    .where("support_messages.id", "=", messageId);
  if (lock) q = q.forUpdate("support_messages");
  const m = await q.executeTakeFirst();
  if (!m) throw notFound("support message");
  return m;
}

type MessageRow = Awaited<ReturnType<typeof loadMessage>>;

const messageView = (m: MessageRow) => ({
  id: m.id,
  customer: { id: m.customer_id, name: m.customer_name, email: m.customer_email },
  subject: m.subject,
  body: m.body,
  receivedAt: iso(m.received_at)!,
  status: m.status,
  answeredBy: m.answered_by,
  answeredAt: iso(m.answered_at),
  closedBy: m.closed_by,
  closedAt: iso(m.closed_at),
});

function requireOpen(m: MessageRow, what: string) {
  if (m.status === "answered") throw invalid(`this message was already answered; ${what}`, { status: m.status });
  if (m.status === "closed") throw invalid(`this message is closed; ${what}`, { status: m.status });
}

// ---------------------------------------------------------------------------------------------
// Reads

/** One support message with its status (D16) and the replies sent to it, drafted and sent text (D15). */
export async function getSupportMessage(ctx: StoreCtx, messageId: string) {
  const m = await loadMessage(ctx.db, ctx.storeId, messageId);
  const replies = await ctx.db
    .selectFrom("support_replies")
    .select([
      "id",
      "to_email",
      "subject",
      "drafted_body",
      "sent_body",
      "edited",
      "sent_by",
      "created_at",
      "pending_action_id",
    ])
    .where("store_id", "=", ctx.storeId)
    .where("message_id", "=", m.id)
    .orderBy("created_at")
    .execute();
  return {
    ...messageView(m),
    replies: replies.map((r) => ({
      id: r.id,
      to: r.to_email,
      subject: r.subject,
      draftedBody: r.drafted_body,
      sentBody: r.sent_body,
      edited: r.edited,
      sentBy: r.sent_by,
      sentAt: iso(r.created_at)!,
      pendingActionId: r.pending_action_id,
    })),
  };
}

/**
 * Subject and customer name of these messages, for labels staff read (the Runs list shows "Draft a
 * reply to Ada Park" instead of a message id). Customer-written: for staff pages only, never for a
 * model (D6). Ids that aren't uuids or aren't this store's are left out.
 */
export async function supportMessageLabels(
  ctx: StoreCtx,
  messageIds: readonly string[],
): Promise<Map<string, { subject: string; customerName: string }>> {
  const ids = [...new Set(messageIds.map((id) => id.toLowerCase()))].filter(isUuid);
  if (!ids.length) return new Map();
  const rows = await ctx.db
    .selectFrom("support_messages")
    .innerJoin("customers", "customers.id", "support_messages.customer_id")
    .select(["support_messages.id", "support_messages.subject", "customers.name"])
    .where("support_messages.store_id", "=", ctx.storeId)
    .where("support_messages.id", "in", ids)
    .execute();
  return new Map(rows.map((r) => [r.id, { subject: r.subject, customerName: r.name }]));
}

/**
 * The inbox: newest first, optionally one status and one customer, with how many of the store's
 * messages are in each status.
 */
export async function listSupportInbox(
  ctx: StoreCtx,
  input: { status?: SupportMessageStatus | null; customerId?: string | null; limit?: number | null } = {},
) {
  const { db, storeId } = ctx;
  const n = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 100);
  let q = db
    .selectFrom("support_messages")
    .innerJoin("customers", "customers.id", "support_messages.customer_id")
    .select([
      "support_messages.id",
      "support_messages.subject",
      "support_messages.body",
      "support_messages.received_at",
      "support_messages.status",
      "support_messages.answered_by",
      "support_messages.answered_at",
      "support_messages.closed_by",
      "support_messages.closed_at",
      "customers.id as customer_id",
      "customers.name as customer_name",
      "customers.email as customer_email",
    ])
    .where("support_messages.store_id", "=", storeId);
  if (input.status) q = q.where("support_messages.status", "=", input.status);
  if (input.customerId) {
    requireUuid(input.customerId, "customer");
    const customer = await db
      .selectFrom("customers")
      .select("id")
      .where("store_id", "=", storeId)
      .where("id", "=", input.customerId)
      .executeTakeFirst();
    if (!customer) throw notFound("customer"); // another store's customer (D13)
    q = q.where("support_messages.customer_id", "=", customer.id);
  }
  const [rows, countRows] = await Promise.all([
    q
      .orderBy("support_messages.received_at", "desc")
      .orderBy("support_messages.id")
      .limit(n + 1)
      .execute(),
    db
      .selectFrom("support_messages")
      .select((eb) => ["status", eb.fn.countAll<string>().as("n")])
      .where("store_id", "=", storeId)
      .groupBy("status")
      .execute(),
  ]);
  const counts: Record<SupportMessageStatus, number> = { open: 0, answered: 0, closed: 0 };
  for (const c of countRows) counts[c.status] = Number(c.n);
  return { items: rows.slice(0, n).map(messageView), counts, truncated: rows.length > n };
}

// ---------------------------------------------------------------------------------------------
// reply_to_customer (guarded, D14)

export interface ReplyInput {
  messageId: string;
  /** What the agent drafted. */
  draftedBody: string;
  /** What the approver sends: the draft, or their edited text (D15). */
  sentBody: string;
}

/** Validates and describes a reply for the approval card. Never writes. */
export async function previewReply(ctx: StoreCtx, input: { messageId: string; body: string }): Promise<ServicePreview> {
  const m = await loadMessage(ctx.db, ctx.storeId, input.messageId);
  requireOpen(m, "a second reply can't be sent");
  const body = requireText(input.body, "body", REPLY_MAX_CHARS);
  return {
    summary: `Send a reply to ${m.customer_name} <${m.customer_email}>`,
    // D14: the card shows the full reply text, who it goes to and which message it answers.
    details: {
      customer: m.customer_name,
      customerEmail: m.customer_email,
      messageId: m.id,
      messageSubject: m.subject,
      messageReceivedAt: iso(m.received_at),
      replySubject: replySubject(m.subject),
      replyBody: body,
    },
  };
}

/**
 * Sends a reply (after approval): one outbox email, one support_replies row with the drafted and
 * the sent text (D15), and the message becomes answered (D16). The message row is locked, so two
 * approvals for the same message can't both send. Replaying the idempotency key returns the first
 * result and sends nothing new (D3).
 */
export async function executeReply(ctx: WriteCtx, input: ReplyInput) {
  const { storeId, now } = ctx;
  const clean = {
    messageId: input.messageId,
    draftedBody: requireText(input.draftedBody, "body", REPLY_MAX_CHARS),
    sentBody: requireText(input.sentBody, "edited reply text", REPLY_MAX_CHARS),
  };
  const sentBy = ctx.actor ?? "staff";
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "reply_to_customer", clean, async (trx) => {
    const m = await loadMessage(trx, storeId, clean.messageId, true);
    requireOpen(m, "nothing was sent");
    const subject = replySubject(m.subject);
    const email = await trx
      .insertInto("outbox_emails")
      .values({ store_id: storeId, to_email: m.customer_email, subject, body: clean.sentBody, created_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    const reply = await trx
      .insertInto("support_replies")
      .values({
        store_id: storeId,
        message_id: m.id,
        pending_action_id: ctx.pendingActionId ?? null,
        outbox_email_id: email.id,
        to_email: m.customer_email,
        subject,
        drafted_body: clean.draftedBody,
        sent_body: clean.sentBody,
        sent_by: sentBy,
        created_at: now,
      })
      .returning(["id", "edited"])
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("support_messages")
      .set({ status: "answered", answered_by: sentBy, answered_at: now })
      .where("store_id", "=", storeId)
      .where("id", "=", m.id)
      .execute();
    return {
      replyId: reply.id,
      messageId: m.id,
      emailId: email.id,
      to: m.customer_email,
      subject,
      /** True when the approver changed the draft; sentBody is what the customer gets. */
      edited: reply.edited,
      sentBody: clean.sentBody,
      messageStatus: "answered" as const,
      summary: reply.edited
        ? `Reply queued to ${m.customer_email} with the approver's edits; message marked answered`
        : `Reply queued to ${m.customer_email}; message marked answered`,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Close without a reply (D16)

export async function closeSupportMessage(ctx: WriteCtx, input: { messageId: string }) {
  const { storeId, now } = ctx;
  const clean = { messageId: input.messageId };
  const closedBy = ctx.actor ?? "staff";
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "close_support_message", clean, async (trx) => {
    const m = await loadMessage(trx, storeId, clean.messageId, true);
    requireOpen(m, "it can't be closed");
    await trx
      .updateTable("support_messages")
      .set({ status: "closed", closed_by: closedBy, closed_at: now })
      .where("store_id", "=", storeId)
      .where("id", "=", m.id)
      .execute();
    return { messageId: m.id, status: "closed" as const, closedBy, closedAt: now.toISOString() };
  });
}

// ---------------------------------------------------------------------------------------------
// Agent level (D18)

export const isAgentLevel = (v: unknown): v is AgentLevel => AGENT_LEVELS.includes(v as AgentLevel);

export async function getAgentLevel(ctx: Pick<StoreCtx, "db" | "storeId">): Promise<AgentLevel> {
  const row = await ctx.db.selectFrom("stores").select("agent_level").where("id", "=", ctx.storeId).executeTakeFirst();
  if (!row) throw notFound("store");
  return row.agent_level;
}

/**
 * Sets the store's agent level. A plain "set to this value": it takes no idempotency key because
 * replaying it is already harmless, and a stored first result would block switching back later.
 */
export async function setAgentLevel(
  ctx: Pick<StoreCtx, "db" | "storeId">,
  level: AgentLevel,
): Promise<{ agentLevel: AgentLevel }> {
  if (!isAgentLevel(level)) throw invalid(`agent level must be one of ${AGENT_LEVELS.join(", ")}`);
  const row = await ctx.db
    .updateTable("stores")
    .set({ agent_level: level })
    .where("id", "=", ctx.storeId)
    .returning("agent_level")
    .executeTakeFirst();
  if (!row) throw notFound("store");
  return { agentLevel: row.agent_level };
}
