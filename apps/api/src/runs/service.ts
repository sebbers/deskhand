/**
 * Starting and finishing chat runs (D8, D9, D12): rate limit, spend cap, conversation, then the
 * loop in the background with its events stored (traceSink) and broadcast to SSE listeners.
 */
import {
  appendEvent,
  conversationMessages,
  countSessionRunsSince,
  createConversation,
  createRun,
  dailySpendBudget,
  decideAction,
  finishRun,
  getConversation,
  getRun,
  listPendingActions,
  listUnfinishedRuns,
  runAgent,
  saveRunMessages,
  traceSink,
  type Budget,
  type RunEvent,
} from "@deskhand/agent";
import type { Database } from "@deskhand/store";
import type { FastifyBaseLogger } from "fastify";
import type { AppContext } from "../context.js";
import { ApiError, notFound } from "../errors.js";
import { LiveRun } from "./registry.js";

const HOUR_MS = 60 * 60 * 1000;
const UNIQUE_VIOLATION = "23505";

export function spendBudget(ctx: AppContext): Budget | undefined {
  const cap = ctx.config.dailySpendCapMicros;
  if (cap === null) return undefined;
  return dailySpendBudget(ctx.db, { capMicros: cap, clock: ctx.now });
}

export async function startRun(
  ctx: AppContext,
  session: { id: string; storeId: string },
  input: { message: string; conversationId: string | null },
  log: FastifyBaseLogger,
): Promise<{ runId: string; conversationId: string }> {
  const { db, config } = ctx;
  const storeId = session.storeId;
  const now = ctx.now();

  // D9: per-session rate limit, counted from the runs table so it holds across restarts.
  const recent = await countSessionRunsSince(db, session.id, new Date(now.getTime() - HOUR_MS));
  if (recent >= config.runsPerHour) {
    throw new ApiError("rate_limited", `You can start ${config.runsPerHour} runs per hour. Try again later.`);
  }
  // D9: daily spend cap, checked before starting (and again before every model call in the loop).
  const budget = spendBudget(ctx);
  if (budget) {
    const decision = await budget.check();
    if (!decision.allowed) {
      throw new ApiError("spend_cap", decision.message ?? "Today's spending limit for model calls has been reached.");
    }
  }

  let conversationId = input.conversationId;
  if (conversationId) {
    if (!(await getConversation(db, storeId, conversationId))) throw notFound("conversation");
    const live = ctx.registry.forConversation(conversationId);
    if (live) {
      // A run that has already finished is only saving its messages: wait for them.
      if (!live.finished) throw new ApiError("conflict", "This conversation already has a run in progress.");
      await live.done;
    }
  } else {
    conversationId = await createConversation(db, storeId);
  }
  const messages = await conversationMessages(db, storeId, conversationId);

  const provider = ctx.createProvider();
  let runId: string;
  try {
    runId = await createRun(db, {
      storeId,
      source: "chat",
      provider: provider.name,
      model: provider.model,
      conversationId,
      sessionId: session.id,
      request: input.message,
    });
  } catch (err) {
    if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
      throw new ApiError("conflict", "This conversation already has a run in progress.");
    }
    throw err;
  }

  const live = new LiveRun(runId, storeId, conversationId);
  ctx.registry.add(live);
  const sink = traceSink(db, runId, (event, seq) => live.broadcast(event, seq));

  live.done = (async () => {
    try {
      const result = await runAgent({
        provider,
        tools: ctx.tools,
        db,
        storeId,
        runId,
        // Demo stores are seeded as of today, so runs use the real clock.
        now: ctx.now,
        messages,
        userMessage: input.message,
        source: "chat",
        limits: { maxTurns: config.maxTurns, maxOutputTokens: config.maxOutputTokens },
        budget,
        approve: (req) => live.waitForDecision(req.actionId, req.expiresAt, ctx.now()),
        emit: sink.emit,
        signal: live.signal,
      });
      await sink.flush();
      await saveRunMessages(db, runId, result.messages);
      if (result.error) log.error({ err: result.error, runId }, "run failed");
    } catch (err) {
      // The loop itself threw (e.g. the trace couldn't be written). Record the end if we can.
      log.error({ err, runId }, "run crashed");
      await sink.flush().catch(() => undefined);
      const event = await failRun(db, ctx, runId, storeId, "internal_error").catch(() => null);
      if (event) live.broadcast(event.event, event.seq);
    } finally {
      ctx.registry.remove(runId);
    }
  })();

  return { runId, conversationId };
}

/**
 * Ends a run that no loop owns any more (crash, or a restart): declines its open approvals,
 * appends run_finished (status failed) and sets the final row. No-op when it already ended.
 */
async function failRun(
  db: Database,
  ctx: Pick<AppContext, "tools" | "now">,
  runId: string,
  storeId: string,
  reason: string,
): Promise<{ event: RunEvent; seq: number | null } | null> {
  const run = await getRun(db, storeId, runId);
  if (!run || (run.status !== "running" && run.status !== "awaiting_approval")) return null;
  // Approvals nobody will answer now. Each gets its approval_resolved event, so a card for it
  // stops reading "Needs your approval", and the time it waited is not counted as the agent's.
  let approvalWaitMs = 0;
  for (const action of await listPendingActions(db, storeId, { runId, status: "pending" })) {
    const now = ctx.now();
    const closed = await decideAction(db, {
      storeId,
      actionId: action.id,
      decision: "declined",
      decidedBy: `system: ${reason}`,
      tools: ctx.tools,
      now,
    }).then(
      () => true,
      () => false,
    );
    if (!closed) continue;
    approvalWaitMs += Math.max(0, now.getTime() - action.createdAt.getTime());
    // Stored as declined (above); the reason says nobody declined it. "expired" is for a window that ran out.
    await appendEvent(db, runId, {
      type: "approval_resolved",
      actionId: action.id,
      decision: "declined",
      ok: true,
      reason: reason === "interrupted" ? "run_interrupted" : "run_failed",
    });
  }
  const event: RunEvent = {
    type: "run_finished",
    status: "failed",
    reason,
    turns: run.turns,
    usage: run.usage,
    costMicros: run.costMicros,
    ...(approvalWaitMs > 0 ? { approvalWaitMs } : {}),
  };
  const seq = await appendEvent(db, runId, event);
  await finishRun(db, runId, { ...event, error: reason });
  return { event, seq };
}

/** At startup: runs a previous process left unfinished can't continue; close them clearly (D9). */
export async function recoverInterruptedRuns(ctx: Pick<AppContext, "db" | "tools" | "now">): Promise<number> {
  const runs = await listUnfinishedRuns(ctx.db);
  for (const r of runs) await failRun(ctx.db, ctx, r.id, r.storeId, "interrupted");
  return runs.length;
}
