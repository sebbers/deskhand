/**
 * Approvals (D4). A person decides here; decideAction's conditional UPDATE makes the first
 * decision win and executes the stored input exactly once. The waiting run (if this server owns
 * it) is then told, and continues with the recorded outcome. See runs/registry.ts.
 */
import { decideAction, getPendingAction, listPendingActions, type PendingAction } from "@deskhand/agent";
import { StoreError } from "@deskhand/store";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { currentSession } from "../auth.js";
import type { AppContext } from "../context.js";
import { notFound, parse } from "../errors.js";

const STATUSES = ["pending", "approved", "declined", "executed", "failed", "expired"] as const;

export function actionView(a: PendingAction, now: Date) {
  // An unanswered action past its expiry is expired, even before anyone touched it.
  const status = a.status === "pending" && a.expiresAt <= now ? "expired" : a.status;
  return {
    id: a.id,
    runId: a.runId,
    source: a.source,
    tool: a.tool,
    input: a.input,
    summary: a.summary,
    details: a.details,
    status,
    expiresAt: a.expiresAt.toISOString(),
    createdAt: a.createdAt.toISOString(),
    decidedAt: a.decidedAt?.toISOString() ?? null,
    decidedBy: a.decidedBy,
    result: a.result,
  };
}

export function actionRoutes(ctx: AppContext) {
  const decide = async (
    storeId: string,
    actionId: string,
    decision: "approved" | "declined",
    editedText?: string | null,
  ) => {
    const action = await getPendingAction(ctx.db, storeId, actionId);
    if (!action) throw notFound("action");
    const live = action.runId ? ctx.registry.byId(action.runId) : undefined;
    try {
      const result = await decideAction(ctx.db, {
        storeId,
        actionId,
        decision,
        decidedBy: "staff",
        tools: ctx.tools,
        now: ctx.now(),
        editedText,
      });
      live?.resolveDecision(actionId, decision);
      return result;
    } catch (err) {
      // A conflict means someone else decided it (and told the run). A rejected edit (D15) decided
      // nothing: the action is still pending and the run keeps waiting. Anything else may have left
      // the action failed: let the run read the outcome rather than wait forever.
      const undecided = err instanceof StoreError && (err.code === "conflict" || err.code === "invalid");
      if (!undecided) live?.resolveDecision(actionId, decision);
      throw err;
    }
  };

  return async (app: FastifyInstance) => {
    app.get("/api/actions", async (request) => {
      const { storeId } = currentSession(request);
      const q = parse(z.object({ status: z.enum(STATUSES).optional(), runId: z.uuid().optional() }), request.query);
      const now = ctx.now();
      const actions = await listPendingActions(ctx.db, storeId, {
        status: q.status,
        runId: q.runId,
        limit: 200,
        order: "desc",
      });
      const items = actions.map((a) => actionView(a, now)).filter((a) => !q.status || a.status === q.status);
      return { items };
    });

    app.post("/api/actions/:id/approve", async (request) => {
      const { storeId } = currentSession(request);
      const { id } = parse(z.object({ id: z.string().max(100) }), request.params);
      // D15: the approver may send their own text for a reply; the draft stays stored.
      const body = parse(z.object({ editedText: z.string().max(20_000).nullish() }), request.body ?? {});
      const r = await decide(storeId, id, "approved", body.editedText);
      return { actionId: r.actionId, status: r.status, result: r.result, error: r.error };
    });

    app.post("/api/actions/:id/decline", async (request) => {
      const { storeId } = currentSession(request);
      const { id } = parse(z.object({ id: z.string().max(100) }), request.params);
      const r = await decide(storeId, id, "declined");
      return { actionId: r.actionId, status: r.status };
    });
  };
}
