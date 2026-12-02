/**
 * Runs, their append-only event log (D8) and pending actions (D4, D10). The one place in
 * packages/agent that builds SQL (CLAUDE.md); actions.ts holds the approval logic on top.
 *
 * - appendEvent picks seq = max+1 for the run in the INSERT itself and retries on a primary-key
 *   collision, so concurrent writers never share a seq. traceSink also serialises one run's events.
 * - text_delta events are never stored (they're for live streaming only).
 * - Nothing here stores API keys or request headers (D11); payloads also go through redactSecrets
 *   as a last line of defence.
 * Tests: test/trace.test.ts.
 */
import { sql } from "kysely";
import type { Database, PendingActionStatus, RunStatus } from "@deskhand/store";
import { addUsage, ZERO_USAGE } from "./pricing.js";
import type { RunEvent, StoredRunEvent, Usage } from "./types.js";

export type RunSource = "chat" | "eval";

export interface CreateRunInput {
  storeId: string;
  source: RunSource;
  provider: string;
  model: string;
}

export async function createRun(db: Database, input: CreateRunInput): Promise<string> {
  const row = await db
    .insertInto("runs")
    .values({
      store_id: input.storeId,
      source: input.source,
      provider: input.provider,
      model: input.model,
      status: "running",
      error: null,
      finished_at: null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export interface RunRow {
  id: string;
  storeId: string;
  source: RunSource;
  provider: string;
  model: string;
  status: RunStatus;
  usage: Usage;
  costMicros: number;
  turns: number;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

/** A run of this store, or null (D13: another store's run is "not found"). */
export async function getRun(db: Database, storeId: string, runId: string): Promise<RunRow | null> {
  const r = await db
    .selectFrom("runs")
    .selectAll()
    .where("id", "=", runId)
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  if (!r) return null;
  return {
    id: r.id,
    storeId: r.store_id,
    source: r.source,
    provider: r.provider,
    model: r.model,
    status: r.status,
    usage: {
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cacheReadTokens: r.cache_read_tokens,
      cacheWriteTokens: r.cache_write_tokens,
    },
    costMicros: r.cost_micros,
    turns: r.turns,
    error: r.error,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

export async function setRunStatus(db: Database, runId: string, status: RunStatus): Promise<void> {
  await db
    .updateTable("runs")
    .set({ status })
    .where("id", "=", runId)
    .where("status", "in", ["running", "awaiting_approval"])
    .execute();
}

/** Adds one model turn's usage and cost to the run's totals. */
export async function addTurnTotals(
  db: Database,
  runId: string,
  turn: { usage: Usage; costMicros: number; turn: number },
): Promise<void> {
  await db
    .updateTable("runs")
    .set((eb) => ({
      input_tokens: eb("input_tokens", "+", turn.usage.inputTokens),
      output_tokens: eb("output_tokens", "+", turn.usage.outputTokens),
      cache_read_tokens: eb("cache_read_tokens", "+", turn.usage.cacheReadTokens),
      cache_write_tokens: eb("cache_write_tokens", "+", turn.usage.cacheWriteTokens),
      cost_micros: eb("cost_micros", "+", turn.costMicros),
      turns: sql<number>`greatest(turns, ${turn.turn})`,
    }))
    .where("id", "=", runId)
    .execute();
}

export interface FinishRunInput {
  status: "finished" | "failed" | "stopped";
  usage: Usage;
  costMicros: number;
  turns: number;
  error?: string | null;
}

/** Final totals (absolute, they match the sum of turn_finished events). */
export async function finishRun(db: Database, runId: string, input: FinishRunInput): Promise<void> {
  await db
    .updateTable("runs")
    .set({
      status: input.status,
      input_tokens: input.usage.inputTokens,
      output_tokens: input.usage.outputTokens,
      cache_read_tokens: input.usage.cacheReadTokens,
      cache_write_tokens: input.usage.cacheWriteTokens,
      cost_micros: input.costMicros,
      turns: input.turns,
      error: input.error ? redactSecrets(input.error) : null,
      finished_at: sql<Date>`now()`,
    })
    .where("id", "=", runId)
    .execute();
}

/** Spend across all runs started since `since` (D9 daily cap). */
export async function spendSince(db: Database, since: Date): Promise<number> {
  const row = await db
    .selectFrom("runs")
    .select(sql<string>`coalesce(sum(cost_micros), 0)::bigint`.as("total"))
    .where("started_at", ">=", since)
    .executeTakeFirstOrThrow();
  return Number(row.total);
}

// ---------------------------------------------------------------------------------------------
// Events

const SECRET = /\b(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,})/g;

/** Defence in depth (D11): keys never belong in traces, so anything shaped like one is masked. */
export function redactSecrets(text: string): string {
  return text.replace(SECRET, "[redacted]");
}

const UNIQUE_VIOLATION = "23505";

/** Stores one event and returns its seq. text_delta is not stored: returns null. */
export async function appendEvent(db: Database, runId: string, event: RunEvent): Promise<number | null> {
  if (event.type === "text_delta") return null;
  const payload = redactSecrets(JSON.stringify(event));
  for (let attempt = 0; ; attempt++) {
    try {
      const row = await sql<{ seq: number }>`
        insert into run_events (run_id, seq, type, payload)
        select ${runId}, coalesce(max(seq), 0) + 1, ${event.type}, ${payload}::jsonb
        from run_events where run_id = ${runId}
        returning seq`.execute(db);
      return row.rows[0]!.seq;
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION && attempt < 20) continue;
      throw err;
    }
  }
}

/** Stored events of a run of this store with seq > afterSeq, in order (D12 reconnect). */
export async function listRunEvents(
  db: Database,
  opts: { storeId: string; runId: string; afterSeq?: number },
): Promise<StoredRunEvent[]> {
  const rows = await db
    .selectFrom("run_events as e")
    .innerJoin("runs as r", "r.id", "e.run_id")
    .select(["e.seq", "e.payload", "e.at"])
    .where("e.run_id", "=", opts.runId)
    .where("r.store_id", "=", opts.storeId)
    .where("e.seq", ">", opts.afterSeq ?? 0)
    .orderBy("e.seq")
    .execute();
  return rows.map((r) => ({ ...(r.payload as RunEvent), seq: r.seq, at: r.at.toISOString() }));
}

// ---------------------------------------------------------------------------------------------
// Trace sink

export type TraceListener = (event: RunEvent, seq: number | null) => void;

export interface TraceSink {
  /** Pass as runAgent's emit. Resolves once the event is stored (text_delta: immediately). */
  emit: (event: RunEvent) => Promise<void>;
  /** Waits for every pending write. */
  flush: () => Promise<void>;
}

/**
 * Wraps the loop's emit: stores every event but text_delta in order, keeps the runs row in step
 * (totals per turn, status awaiting_approval while waiting, final status and totals), then hands
 * the event and its seq to `listener` (e.g. the SSE stream). text_delta goes to the listener at once.
 */
export function traceSink(db: Database, runId: string, listener?: TraceListener): TraceSink {
  let chain: Promise<void> = Promise.resolve();
  let usage = ZERO_USAGE;
  const write = async (event: RunEvent) => {
    const seq = await appendEvent(db, runId, event);
    switch (event.type) {
      case "turn_finished":
        usage = addUsage(usage, event.usage);
        await addTurnTotals(db, runId, event);
        break;
      case "approval_requested":
        await setRunStatus(db, runId, "awaiting_approval");
        break;
      case "approval_resolved":
        await setRunStatus(db, runId, "running");
        break;
      case "run_finished":
        await finishRun(db, runId, {
          status: event.status,
          usage: event.usage,
          costMicros: event.costMicros,
          turns: event.turns,
          error: event.status === "failed" ? (event.reason ?? "failed") : null,
        });
        break;
    }
    listener?.(event, seq);
  };
  return {
    emit(event) {
      if (event.type === "text_delta") {
        listener?.(event, null);
        return Promise.resolve();
      }
      const next = chain.then(() => write(event));
      chain = next.catch(() => undefined);
      return next;
    },
    flush: () => chain,
  };
}

// ---------------------------------------------------------------------------------------------
// Pending actions (logic in actions.ts)

export type ActionSource = "chat" | "eval" | "mcp";

export interface PendingAction {
  id: string;
  storeId: string;
  runId: string | null;
  source: ActionSource;
  tool: string;
  input: unknown;
  summary: string;
  status: PendingActionStatus;
  expiresAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  result: unknown;
  createdAt: Date;
}

const ACTION_COLUMNS = [
  "id",
  "store_id",
  "run_id",
  "source",
  "tool",
  "input",
  "summary",
  "status",
  "expires_at",
  "decided_at",
  "decided_by",
  "result",
  "created_at",
] as const;

interface ActionRow {
  id: string;
  store_id: string;
  run_id: string | null;
  source: ActionSource;
  tool: string;
  input: unknown;
  summary: string;
  status: PendingActionStatus;
  expires_at: Date;
  decided_at: Date | null;
  decided_by: string | null;
  result: unknown;
  created_at: Date;
}

function toAction(r: ActionRow): PendingAction {
  return {
    id: r.id,
    storeId: r.store_id,
    runId: r.run_id,
    source: r.source,
    tool: r.tool,
    input: r.input,
    summary: r.summary,
    status: r.status,
    expiresAt: r.expires_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by,
    result: r.result,
    createdAt: r.created_at,
  };
}

export async function insertPendingAction(
  db: Database,
  input: {
    storeId: string;
    runId: string | null;
    source: ActionSource;
    tool: string;
    input: unknown;
    summary: string;
    expiresAt: Date;
    tokenHash: Buffer | null;
  },
): Promise<string> {
  const row = await db
    .insertInto("pending_actions")
    .values({
      store_id: input.storeId,
      run_id: input.runId,
      source: input.source,
      tool: input.tool,
      input: JSON.stringify(input.input),
      summary: input.summary,
      status: "pending",
      confirmation_token_hash: input.tokenHash,
      expires_at: input.expiresAt,
      decided_at: null,
      decided_by: null,
      result: null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** A pending action of this store, or null (D13). */
export async function getPendingAction(db: Database, storeId: string, actionId: string): Promise<PendingAction | null> {
  if (!isUuid(actionId)) return null;
  const row = await db
    .selectFrom("pending_actions")
    .select(ACTION_COLUMNS)
    .where("id", "=", actionId)
    .where("store_id", "=", storeId)
    .executeTakeFirst();
  return row ? toAction(row) : null;
}

export async function listPendingActions(
  db: Database,
  storeId: string,
  opts: { status?: PendingActionStatus; runId?: string } = {},
): Promise<PendingAction[]> {
  let q = db.selectFrom("pending_actions").select(ACTION_COLUMNS).where("store_id", "=", storeId);
  if (opts.status) q = q.where("status", "=", opts.status);
  if (opts.runId) q = q.where("run_id", "=", opts.runId);
  const rows = await q.orderBy("created_at").execute();
  return rows.map(toAction);
}

/**
 * pending -> approved|declined in one conditional UPDATE (only while unexpired). Returns null when
 * the action isn't pending, isn't this store's, or has expired.
 */
export async function transitionPendingAction(
  db: Database,
  input: { storeId: string; actionId: string; to: "approved" | "declined"; decidedBy: string; now: Date },
): Promise<PendingAction | null> {
  if (!isUuid(input.actionId)) return null;
  const row = await db
    .updateTable("pending_actions")
    .set({ status: input.to, decided_at: input.now, decided_by: input.decidedBy })
    .where("id", "=", input.actionId)
    .where("store_id", "=", input.storeId)
    .where("status", "=", "pending")
    .where("expires_at", ">", input.now)
    .returning(ACTION_COLUMNS)
    .executeTakeFirst();
  return row ? toAction(row) : null;
}

/** pending -> expired (no-op when it isn't pending any more). */
export async function expirePendingAction(
  db: Database,
  input: { storeId: string; actionId: string; decidedBy: string; now: Date },
): Promise<void> {
  await db
    .updateTable("pending_actions")
    .set({ status: "expired", decided_at: input.now, decided_by: input.decidedBy })
    .where("id", "=", input.actionId)
    .where("store_id", "=", input.storeId)
    .where("status", "=", "pending")
    .execute();
}

/** approved -> executed|failed with its result. */
export async function recordActionOutcome(
  db: Database,
  input: { actionId: string; status: "executed" | "failed"; result: unknown },
): Promise<void> {
  await db
    .updateTable("pending_actions")
    .set({ status: input.status, result: JSON.stringify(input.result ?? null) })
    .where("id", "=", input.actionId)
    .where("status", "=", "approved")
    .execute();
}

export async function findActionIdByTokenHash(
  db: Database,
  storeId: string,
  tokenHash: Buffer,
): Promise<string | null> {
  const row = await db
    .selectFrom("pending_actions")
    .select("id")
    .where("store_id", "=", storeId)
    .where("confirmation_token_hash", "=", tokenHash)
    .executeTakeFirst();
  return row?.id ?? null;
}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
