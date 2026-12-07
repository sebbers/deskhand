/**
 * Agent runs, their SSE stream, and conversations (docs/API.md "Agent runs"; D8, D9, D12).
 */
import {
  getConversation,
  getRun,
  listRunEvents,
  listRuns,
  runApprovalWaits,
  STOP_NOTICES,
  type RunEvent,
  type RunRow,
  type StoredRunEvent,
} from "@deskhand/agent";
import { supportMessageLabels } from "@deskhand/store";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { currentSession } from "../auth.js";
import type { AppContext } from "../context.js";
import { ApiError, notFound, parse } from "../errors.js";
import { startRun } from "../runs/service.js";

const HEARTBEAT_MS = 15_000;

const runIdParams = z.object({ runId: z.string().max(100) });

/** What a run list needs beyond the run row: see describeRuns. */
export interface RunExtras {
  /** Time the run waited for a person's approval; the rest of its elapsed time is the agent's. */
  approvalWaitMs: number;
  /** A readable title for a request that carries only an id ("Draft a reply to support message <uuid>"). */
  requestLabel: string | null;
}

const DRAFT_REQUEST =
  /^\s*Draft a reply to support message ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.?\s*$/i;

/**
 * The extras for these runs, in two queries. The label holds the customer's name and subject: it
 * goes to staff pages only. The request the model saw keeps the bare id (D6).
 */
export async function describeRuns(
  ctx: AppContext,
  storeId: string,
  runs: readonly RunRow[],
): Promise<Map<string, RunExtras>> {
  const messageIdOf = (run: RunRow) => DRAFT_REQUEST.exec(run.request ?? "")?.[1]?.toLowerCase() ?? null;
  const [waits, labels] = await Promise.all([
    runApprovalWaits(
      ctx.db,
      storeId,
      runs.map((r) => r.id),
    ),
    supportMessageLabels(
      { db: ctx.db, storeId, now: ctx.now() },
      runs.flatMap((r) => messageIdOf(r) ?? []),
    ),
  ]);
  return new Map(
    runs.map((run) => {
      const id = messageIdOf(run);
      const message = id ? labels.get(id) : undefined;
      return [
        run.id,
        {
          approvalWaitMs: waits.get(run.id) ?? 0,
          requestLabel: message ? `Draft a reply to ${message.customerName}: \u201c${message.subject}\u201d` : null,
        },
      ];
    }),
  );
}

export function runSummary(run: RunRow, extras?: RunExtras) {
  return {
    approvalWaitMs: extras?.approvalWaitMs ?? 0,
    requestLabel: extras?.requestLabel ?? null,
    id: run.id,
    conversationId: run.conversationId,
    status: run.status,
    provider: run.provider,
    model: run.model,
    turns: run.turns,
    usage: run.usage,
    costMicros: run.costMicros,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    error: run.error,
    request: run.request,
  };
}

/** Why a run ended other than normally, and the sentence the staff member sees (D9). */
function endOf(events: StoredRunEvent[]): { reason: string | null; notice: string | null } {
  const fin = events.find((e) => e.type === "run_finished");
  const reason = fin?.type === "run_finished" ? (fin.reason ?? null) : null;
  if (!reason) return { reason: null, notice: null };
  return { reason, notice: STOP_NOTICES[reason] ?? `The run stopped: ${reason}.` };
}

export function runRoutes(ctx: AppContext) {
  return async (app: FastifyInstance) => {
    app.post("/api/runs", async (request, reply) => {
      const session = currentSession(request);
      const body = parse(
        z.object({
          message: z.string().trim().min(1).max(4000),
          conversationId: z.uuid().nullable(),
        }),
        request.body ?? {},
      );
      const started = await startRun(ctx, session, body, request.log);
      return reply.status(202).send(started);
    });

    app.get("/api/runs", async (request) => {
      const { storeId } = currentSession(request);
      const q = parse(
        z.object({
          conversationId: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
        request.query,
      );
      const runs = await listRuns(ctx.db, storeId, { conversationId: q.conversationId, limit: q.limit ?? 20 });
      const extras = await describeRuns(ctx, storeId, runs);
      return { items: runs.map((r) => runSummary(r, extras.get(r.id))) };
    });

    app.get("/api/runs/:runId", async (request) => {
      const { storeId } = currentSession(request);
      const { runId } = parse(runIdParams, request.params);
      const run = await getRun(ctx.db, storeId, runId);
      if (!run) throw notFound("run");
      const events = await listRunEvents(ctx.db, { storeId, runId });
      const extras = await describeRuns(ctx, storeId, [run]);
      return { run: { ...runSummary(run, extras.get(run.id)), ...endOf(events) }, events };
    });

    app.post("/api/runs/:runId/stop", async (request, reply) => {
      const { storeId } = currentSession(request);
      const { runId } = parse(runIdParams, request.params);
      const run = await getRun(ctx.db, storeId, runId);
      if (!run) throw notFound("run");
      // Aborts the loop; a pending approval is declined by the loop (loop.ts waitForApproval).
      ctx.registry.get(storeId, runId)?.stop();
      return reply.status(202).send({ runId, status: run.status });
    });

    // D12: replay stored events after Last-Event-ID (or ?after), then live ones.
    app.get("/api/runs/:runId/events", async (request, reply) => {
      const { storeId } = currentSession(request);
      const { runId } = parse(runIdParams, request.params);
      const q = parse(z.object({ after: z.coerce.number().int().min(0).optional() }), request.query);
      const header = request.headers["last-event-id"];
      const fromHeader = typeof header === "string" && /^\d{1,9}$/.test(header) ? Number(header) : undefined;
      const after = fromHeader ?? q.after ?? 0;

      const run = await getRun(ctx.db, storeId, runId);
      if (!run) throw notFound("run");

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        ...(reply.getHeaders() as Record<string, string>),
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });

      let lastSeq = after;
      let closed = false;
      // Live events that arrive while stored ones are being replayed wait here.
      let buffer: [RunEvent, number | null][] | null = [];
      let unsubscribe = () => {};
      const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);

      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        res.end();
      };
      res.on("close", close);

      const send = (event: RunEvent, seq: number | null, at?: string) => {
        if (closed) return;
        if (seq !== null) {
          if (seq <= lastSeq) return; // already sent (replay and live overlap)
          lastSeq = seq;
          const data = { ...event, seq, at: at ?? new Date().toISOString() };
          res.write(`id: ${seq}\nevent: ${event.type}\ndata: ${JSON.stringify(data)}\n\n`);
        } else {
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        }
        if (event.type === "run_finished") close();
      };

      // Subscribe before reading the stored events, so nothing falls between the two.
      const live = ctx.registry.get(storeId, runId);
      if (live) {
        unsubscribe = live.subscribe((event, seq) => {
          if (buffer) buffer.push([event, seq]);
          else send(event, seq);
        });
      }
      try {
        const stored = await listRunEvents(ctx.db, { storeId, runId, afterSeq: after });
        for (const e of stored) {
          const { seq, at, ...event } = e;
          send(event as RunEvent, seq, at);
        }
      } catch (err) {
        request.log.error({ err, runId }, "SSE replay failed");
        close();
        return;
      }
      const pending = buffer;
      buffer = null;
      for (const [event, seq] of pending) send(event, seq);
      // Not live: the run is over (or its process is gone). Everything stored has been sent.
      if (!live || live.finished) close();
    });

    // The store's recent conversations (D13), newest activity first, each named by its first
    // request: the way back to one after "New conversation" in the assistant column.
    app.get("/api/conversations", async (request) => {
      const { storeId } = currentSession(request);
      const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(50).optional() }), request.query);
      // Runs are stored newest first; a conversation's first request is its oldest run among them.
      const runs = await listRuns(ctx.db, storeId, { limit: 300 });
      const byConversation = new Map<string, RunRow[]>();
      for (const run of runs) {
        if (!run.conversationId) continue;
        byConversation.set(run.conversationId, [...(byConversation.get(run.conversationId) ?? []), run]);
      }
      const recent = [...byConversation.entries()].slice(0, q.limit ?? 10);
      const firsts = recent.map(([, rs]) => rs[rs.length - 1]!);
      const extras = await describeRuns(ctx, storeId, firsts);
      return {
        items: recent.map(([id, rs]) => {
          const first = rs[rs.length - 1]!;
          const last = rs[0]!;
          return {
            id,
            title: extras.get(first.id)?.requestLabel ?? first.request ?? "",
            startedAt: first.startedAt.toISOString(),
            lastActivityAt: (last.finishedAt ?? last.startedAt).toISOString(),
            runs: rs.length,
            active: rs.some((r) => r.status === "running" || r.status === "awaiting_approval"),
          };
        }),
      };
    });

    app.get("/api/conversations/:id", async (request) => {
      const { storeId } = currentSession(request);
      const { id } = parse(z.object({ id: z.string().max(100) }), request.params);
      const conversation = await getConversation(ctx.db, storeId, id);
      if (!conversation) throw notFound("conversation");
      const runs = await listRuns(ctx.db, storeId, { conversationId: id, limit: 200, order: "asc" });
      const messages: { role: "user" | "assistant"; text: string; runId: string }[] = [];
      const summaries = [];
      const extras = await describeRuns(ctx, storeId, runs);
      for (const run of runs) {
        const events = await listRunEvents(ctx.db, { storeId, runId: run.id });
        summaries.push({ ...runSummary(run, extras.get(run.id)), ...endOf(events) });
        if (run.request) messages.push({ role: "user", text: run.request, runId: run.id });
        const text = events
          .flatMap((e) => (e.type === "assistant_text" ? [e.text] : []))
          .join("\n\n")
          .trim();
        if (text) messages.push({ role: "assistant", text, runId: run.id });
      }
      return { id: conversation.id, createdAt: conversation.createdAt.toISOString(), runs: summaries, messages };
    });
  };
}

export { ApiError };
