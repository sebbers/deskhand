/**
 * Read-only admin pages (docs/API.md "Store data"). Every call goes through a store service with
 * the session's storeId (D13): an id from another store is 404. Customer-written text is returned
 * raw; the web app renders it as text.
 *
 * Phase 3 step 1 adds the support inbox (message status D16, replies D14/D15) and the store's
 * agent level (D18). Closing a message and changing the level are staff actions through this API;
 * no agent tool can do either. Tests: apps/api/test/support.test.ts.
 */
import { agentActivity, listPendingActions, listRuns } from "@deskhand/agent";
import {
  AGENT_LEVELS,
  closeSupportMessage,
  getAgentLevel,
  getCustomer,
  getLicense,
  getOrder,
  getStoreInfo,
  getSupportMessage,
  isUuid,
  listCustomersPage,
  listOrdersPage,
  listSubscriptionsPage,
  listSupportInbox,
  refundableOrderNumbers,
  setAgentLevel,
  type StoreCtx,
} from "@deskhand/store";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { currentSession } from "../auth.js";
import type { AppContext } from "../context.js";
import { notFound, parse } from "../errors.js";
import { actionView } from "./actions.js";

/** What the demo checklist points at in a freshly seeded store (packages/store/src/seed/fixtures.ts). */
const REPLY_TOOL = "reply_to_customer";
const TOUR_DRAFT_CUSTOMER = "felix.brandt@example.com";
const TOUR_REFUSE_ORDER = 1042;
const TOUR_APPROVE_ORDER = 1214;

/**
 * The message a reply action answers, lower-cased. The model's input may spell the uuid in upper
 * case (z.uuid() accepts it); the preview's details carry the id as the database has it.
 */
function replyMessageId(a: { details: unknown; input: unknown }): string | null {
  const fromPreview = (a.details as { messageId?: unknown } | null)?.messageId;
  const fromInput = (a.input as { messageId?: unknown } | null)?.messageId;
  const id = typeof fromPreview === "string" ? fromPreview : fromInput;
  return typeof id === "string" ? id.toLowerCase() : null;
}

const limit = z.coerce.number().int().min(1).max(100).optional();
const text = z.string().max(200).optional();
const id = z.object({ id: z.string().max(200) });

export function storeRoutes(ctx: AppContext) {
  const storeCtx = (request: FastifyRequest): StoreCtx => ({
    db: ctx.db,
    storeId: currentSession(request).storeId,
    now: ctx.now(),
  });

  return async (app: FastifyInstance) => {
    app.get("/api/customers", async (request) => {
      const q = parse(z.object({ q: text, limit, cursor: text }), request.query);
      return listCustomersPage(storeCtx(request), q);
    });

    app.get("/api/customers/:id", async (request) => {
      const p = parse(id, request.params);
      return getCustomer(storeCtx(request), p.id);
    });

    app.get("/api/orders", async (request) => {
      const q = parse(z.object({ q: text, customerId: text, limit, cursor: text }), request.query);
      return listOrdersPage(storeCtx(request), q);
    });

    app.get("/api/orders/:number", async (request) => {
      const p = parse(z.object({ number: z.string().max(200) }), request.params);
      // The human number (1042) or the order uuid.
      if (/^\d{1,9}$/.test(p.number)) return getOrder(storeCtx(request), Number(p.number));
      if (isUuid(p.number)) return getOrder(storeCtx(request), p.number);
      throw notFound("order");
    });

    app.get("/api/subscriptions", async (request) => {
      const q = parse(
        z.object({ status: z.enum(["active", "canceled"]).optional(), limit, cursor: text }),
        request.query,
      );
      return listSubscriptionsPage(storeCtx(request), q);
    });

    app.get("/api/licenses/:idOrKey", async (request) => {
      const p = parse(z.object({ idOrKey: z.string().max(200) }), request.params);
      const ref = isUuid(p.idOrKey) ? { id: p.idOrKey } : { key: p.idOrKey };
      return getLicense(storeCtx(request), ref);
    });

    app.get("/api/support-messages", async (request) => {
      const q = parse(
        z.object({ customerId: text, status: z.enum(["open", "answered", "closed"]).optional(), limit }),
        request.query,
      );
      const sctx = storeCtx(request);
      const [inbox, pending] = await Promise.all([
        listSupportInbox(sctx, { customerId: q.customerId || null, status: q.status ?? null, limit: q.limit ?? 50 }),
        // This store's own pending actions (D13): a reply draft still waiting marks its message.
        listPendingActions(ctx.db, sctx.storeId, { status: "pending" }),
      ]);
      const waiting = new Set(
        pending
          .filter((a) => a.tool === REPLY_TOOL && a.expiresAt.getTime() > sctx.now.getTime())
          .map(replyMessageId)
          .filter((id): id is string => id !== null),
      );
      return { ...inbox, items: inbox.items.map((m) => ({ ...m, draftWaiting: waiting.has(m.id.toLowerCase()) })) };
    });

    // One message with its status (D16), the replies sent (drafted and sent text, D15) and any
    // reply still waiting for approval (D14), so the inbox can show the card next to the message.
    app.get("/api/support-messages/:id", async (request) => {
      const p = parse(id, request.params);
      const sctx = storeCtx(request);
      const message = await getSupportMessage(sctx, p.id);
      // Every reply draft of this store (D13), newest first: the one still waiting, and the ones
      // that were declined, stopped or left to expire, so the page can say what became of them.
      const drafts = (await listPendingActions(ctx.db, sctx.storeId, { tool: REPLY_TOOL, order: "desc", limit: 500 }))
        .filter((a) => replyMessageId(a) === message.id.toLowerCase())
        .map((a) => ({ view: actionView(a, sctx.now), decidedBy: a.decidedBy }));
      const pendingReplies = drafts.map((d) => d.view).filter((a) => a.status === "pending");
      const unsentDrafts = drafts.flatMap(({ view, decidedBy }) => {
        const outcome =
          view.status === "expired"
            ? ("expired" as const)
            : view.status !== "declined"
              ? null
              : decidedBy?.startsWith("system:")
                ? ("stopped" as const) // the run ended before anyone decided (stopped, or it failed)
                : ("declined" as const);
        if (!outcome) return [];
        const body = (view.details as { replyBody?: unknown } | null)?.replyBody;
        return [
          {
            id: view.id,
            runId: view.runId,
            outcome,
            // An expired draft nobody touched has no decision time: it ended when it expired.
            at: view.decidedAt ?? view.expiresAt,
            draftedBody: typeof body === "string" ? body : null,
          },
        ];
      });
      return { ...message, pendingReplies, unsentDrafts: unsentDrafts.slice(0, 5) };
    });

    // D16: close without a reply. Only an open message can be closed.
    app.post("/api/support-messages/:id/close", async (request) => {
      const p = parse(id, request.params);
      return closeSupportMessage(
        { ...storeCtx(request), idempotencyKey: `close-support-message:${p.id}`, actor: "staff" },
        { messageId: p.id },
      );
    });

    // The demo's "Try it" checklist: what this visitor has done so far, and what each step should
    // open next. Everything is read from this session's own store (D13); nothing here is settable.
    app.get("/api/tour", async (request) => {
      const sctx = storeCtx(request);
      const store = await getStoreInfo(ctx.db, sctx.storeId);
      if (!store?.isDemo) throw notFound("tour");
      const [activity, pending, inbox, refundable, runs] = await Promise.all([
        agentActivity(ctx.db, sctx.storeId),
        listPendingActions(ctx.db, sctx.storeId, { status: "pending" }),
        listSupportInbox(sctx, { status: "open", limit: 100 }),
        refundableOrderNumbers(sctx, [TOUR_REFUSE_ORDER, TOUR_APPROVE_ORDER]),
        listRuns(ctx.db, sctx.storeId, { limit: 1 }),
      ]);
      const live = pending.filter((a) => a.expiresAt.getTime() > sctx.now.getTime());
      const reply = activity.actions[REPLY_TOOL] ?? {};
      const executedOther = Object.entries(activity.actions).some(
        ([tool, by]) => tool !== REPLY_TOOL && (by.executed ?? 0) > 0,
      );
      const pendingReply = live.find((a) => a.tool === REPLY_TOOL);
      const pendingReplyMessage = (pendingReply?.input as { messageId?: unknown } | undefined)?.messageId;
      // The message whose draft shows the most: the customer who was charged twice. Any open one will do.
      const draftMessage =
        inbox.items.find((m) => m.customer.email === TOUR_DRAFT_CUSTOMER) ?? inbox.items.at(-1) ?? null;
      // Step 3 and step 4 ask about different orders when they can, so doing one leaves the other possible.
      const refuseOrder = refundable.find((n) => n !== TOUR_APPROVE_ORDER) ?? refundable[0] ?? null;
      const approveOrder = refundable.includes(TOUR_APPROVE_ORDER)
        ? TOUR_APPROVE_ORDER
        : (refundable.find((n) => n !== refuseOrder) ?? refundable[0] ?? null);
      return {
        done: {
          drafted: Object.values(reply).some((n) => (n ?? 0) > 0),
          sent: (reply.executed ?? 0) > 0,
          refused: activity.refusedByLevel,
          approved: executedOther,
        },
        draftMessage: draftMessage
          ? { id: draftMessage.id, subject: draftMessage.subject, customerName: draftMessage.customer.name }
          : null,
        pendingReplyMessageId: typeof pendingReplyMessage === "string" ? pendingReplyMessage : null,
        pendingActionWaiting: live.some((a) => a.tool !== REPLY_TOOL),
        refuseOrder,
        approveOrder,
        latestRunId: runs[0]?.id ?? null,
      };
    });

    // D18: the store's agent level.
    app.get("/api/settings", async (request) => {
      return { agentLevel: await getAgentLevel(storeCtx(request)), agentLevels: AGENT_LEVELS };
    });

    app.post("/api/settings/agent-level", async (request) => {
      const body = parse(z.object({ agentLevel: z.enum(["draft_only", "actions_with_approval"]) }), request.body ?? {});
      return setAgentLevel(storeCtx(request), body.agentLevel);
    });
  };
}
