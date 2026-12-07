/**
 * The provider-neutral agent loop (D4, D5, D7, D8, D9).
 *
 * One call = one staff message on a conversation: call the model, run the tool calls of the turn,
 * send all their results back in one user message, repeat until the model ends its turn or a
 * bound stops the run. Guarded tools never run here directly: they become a pending action and
 * the run waits for `approve()` (a person). Tests: test/loop.test.ts.
 */
import { StoreError, type Database } from "@deskhand/store";
import { createPendingAction, decideAction, getPendingAction, type DecideResult } from "./actions.js";
import { agentLevelRefusal } from "./level.js";
import { ProviderError, UnpricedModelError } from "./errors.js";
import { addUsage, ZERO_USAGE } from "./pricing.js";
import { dateContext, SYSTEM_PROMPT } from "./prompt.js";
import { toToolSpecs } from "./schema.js";
import type { ActionPreview, Block, Message, Provider, RunEvent, ToolContext, ToolDef, Usage } from "./types.js";

export interface ApprovalRequest {
  runId: string;
  actionId: string;
  callId: string;
  tool: string;
  input: unknown;
  preview: ActionPreview;
  expiresAt: Date;
}

export type ApprovalAnswer =
  | "approved"
  | "declined"
  | {
      decision: "approved" | "declined";
      decidedBy?: string;
      /** D15: the approver's replacement for the tool's editable text (see decideAction). */
      editedText?: string | null;
    };

export type BudgetDecision = { allowed: true } | { allowed: false; message?: string };

/** D9: asked before every model call. */
export interface Budget {
  check(): BudgetDecision | Promise<BudgetDecision>;
}

export interface RunLimits {
  /** Model turns per run (D9). Default 12. */
  maxTurns?: number;
  /** Max output tokens per model turn. Default 4096. */
  maxOutputTokens?: number;
}

export interface RunAgentOptions {
  provider: Provider;
  tools: readonly ToolDef[];
  db: Database;
  storeId: string;
  /** The run row (createRun). Used in idempotency keys and on pending actions. */
  runId: string;
  /** The store's clock (ToolContext.now, expiry, the date line). */
  now: Date | (() => Date);
  /** The conversation so far (earlier runs' `messages`), [] for a new chat. */
  messages: Message[];
  /** The staff member's new message. */
  userMessage: string;
  system?: string;
  source?: "chat" | "eval";
  limits?: RunLimits;
  budget?: Budget;
  /** Ask a person. Called once per guarded call, after the pending action exists. */
  approve: (request: ApprovalRequest) => Promise<ApprovalAnswer>;
  /** Event sink (e.g. traceSink(db, runId).emit). Awaited, except for text_delta. */
  emit?: (event: RunEvent) => void | Promise<void>;
  signal?: AbortSignal;
  /** How long an approval card stays valid. */
  actionTtlMs?: number;
}

export type RunStatus = "finished" | "failed" | "stopped";

export interface RunResult {
  runId: string;
  status: RunStatus;
  /** Set when status isn't "finished": max_turns, spend_cap, refusal, max_tokens, aborted, ... */
  reason?: string;
  /** A sentence for the staff member when the run didn't finish normally (D9: never silently). */
  notice?: string;
  /** The whole conversation including this run, with native content. Pass it to the next run. */
  messages: Message[];
  usage: Usage;
  costMicros: number;
  turns: number;
  /** The unexpected error behind a "failed" run, for the caller's logs. Not stored or streamed. */
  error?: unknown;
}

export const DEFAULT_MAX_TURNS = 12;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

/** What each stop reason tells the staff member. */
export const STOP_NOTICES: Record<string, string> = {
  max_turns: "The assistant stopped after reaching the limit on steps for one request. Ask again to continue.",
  spend_cap: "The assistant is paused: today's spending limit for model calls has been reached.",
  refusal: "The model declined to continue with this request.",
  max_tokens: "The model's reply was cut off by the output limit, so nothing in it was carried out.",
  aborted: "The run was stopped.",
  other: "The model stopped unexpectedly.",
  provider_error: "The model provider returned an error.",
  internal_error: "Something went wrong while running a tool.",
  unpriced_model: "This model has no configured price, so runs are disabled for it.",
};

type ToolResultBlock = Extract<Block, { type: "tool_result" }>;
type ToolCallBlock = Extract<Block, { type: "tool_call" }>;

class Stop extends Error {
  constructor(
    readonly status: RunStatus,
    readonly reason: string,
    readonly notice?: string,
  ) {
    super(reason);
  }
}

const json = (value: unknown) => JSON.stringify(value ?? null);
const errorResult = (id: string, code: string, message: string, extra?: Record<string, unknown>): ToolResultBlock => ({
  type: "tool_result",
  id,
  content: json({ error: { code, message, ...extra } }),
  isError: true,
});

export async function runAgent(opts: RunAgentOptions): Promise<RunResult> {
  const { provider, db, storeId, runId, signal } = opts;
  const maxTurns = opts.limits?.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxOutputTokens = opts.limits?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const clock = typeof opts.now === "function" ? opts.now : () => opts.now as Date;
  const system = opts.system ?? SYSTEM_PROMPT;
  // Throws ToolSchemaError on a convention break: a programming error, before the run starts.
  const specs = toToolSpecs(opts.tools);
  const byName = new Map(opts.tools.map((t) => [t.name, t]));

  const emit = async (event: RunEvent) => {
    await opts.emit?.(event);
  };
  const emitDelta = (text: string) => {
    if (!opts.emit) return;
    try {
      const r = opts.emit({ type: "text_delta", text });
      if (r instanceof Promise) r.catch(() => undefined);
    } catch {
      // A broken live stream never breaks the run; stored events carry the text anyway.
    }
  };

  const messages: Message[] = [
    ...opts.messages,
    {
      role: "user",
      blocks: [
        { type: "text", text: dateContext(clock()) },
        { type: "text", text: opts.userMessage },
      ],
    },
  ];
  let usage = ZERO_USAGE;
  let costMicros = 0;
  let turns = 0;
  /** Results of the turn in progress, so a stop mid-turn can still answer every call. */
  let pending: { calls: ToolCallBlock[]; results: ToolResultBlock[] } | null = null;

  await emit({ type: "run_started", runId, provider: provider.name, model: provider.model, request: opts.userMessage });

  /** Time this run spent waiting for a person to decide (not the agent's working time). */
  let approvalWaitMs = 0;

  const finish = async (status: RunStatus, reason?: string, notice?: string, error?: unknown): Promise<RunResult> => {
    if (pending) {
      // Every tool call needs a result before the conversation can continue (both providers).
      const answered = new Set(pending.results.map((r) => r.id));
      const results = [...pending.results];
      for (const call of pending.calls) {
        if (!answered.has(call.id)) {
          results.push(errorResult(call.id, "not_run", `Not run: the run stopped (${reason ?? status}).`));
        }
      }
      messages.push({ role: "user", blocks: results });
      pending = null;
    }
    const result: RunResult = { runId, status, messages, usage, costMicros, turns };
    if (error !== undefined) result.error = error;
    if (reason) {
      result.reason = reason;
      result.notice = notice ?? STOP_NOTICES[reason] ?? `The run stopped: ${reason}.`;
    }
    await emit({
      type: "run_finished",
      status,
      reason,
      turns,
      usage,
      costMicros,
      ...(approvalWaitMs > 0 ? { approvalWaitMs: Math.round(approvalWaitMs) } : {}),
    });
    return result;
  };

  try {
    // Unknown price is an error at run start (pricing.ts), unless explicitly allowed.
    provider.costMicros(ZERO_USAGE, provider.model);

    for (;;) {
      if (signal?.aborted) throw new Stop("stopped", "aborted");
      if (turns >= maxTurns) throw new Stop("stopped", "max_turns");
      if (opts.budget) {
        const decision = await opts.budget.check();
        if (!decision.allowed) throw new Stop("stopped", "spend_cap", decision.message);
      }

      const turn = turns + 1;
      const started = performance.now();
      const response = await provider.complete({ system, tools: specs, messages, maxOutputTokens, signal }, (delta) =>
        emitDelta(delta),
      );
      const latencyMs = Math.round(performance.now() - started);
      const turnCost = provider.costMicros(response.usage, response.model);
      turns = turn;
      usage = addUsage(usage, response.usage);
      costMicros += turnCost;
      messages.push(response.message);

      const text = response.message.blocks
        .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("");
      if (text) await emit({ type: "assistant_text", turn, text });
      await emit({
        type: "turn_finished",
        turn,
        model: response.model,
        stopReason: response.stopReason,
        usage: response.usage,
        costMicros: turnCost,
        latencyMs,
      });

      const calls = response.message.blocks.filter((b): b is ToolCallBlock => b.type === "tool_call");
      pending = { calls, results: [] };
      // Refusal or a cut-off turn: run none of its tools (they may be truncated).
      if (response.stopReason === "refusal") throw new Stop("stopped", "refusal");
      if (response.stopReason === "max_tokens") throw new Stop("stopped", "max_tokens");
      if (calls.length === 0) {
        pending = null;
        if (response.stopReason === "other") throw new Stop("stopped", "other");
        return await finish("finished");
      }

      for (const call of calls) {
        if (signal?.aborted) throw new Stop("stopped", "aborted");
        pending.results.push(await runToolCall(call));
      }
      messages.push({ role: "user", blocks: pending.results });
      pending = null;
    }
  } catch (err) {
    if (err instanceof Stop) return finish(err.status, err.reason, err.notice);
    if (err instanceof ProviderError && err.kind === "aborted") return finish("stopped", "aborted");
    if (signal?.aborted) return finish("stopped", "aborted");
    if (err instanceof ProviderError) {
      return finish("failed", "provider_error", `The model provider failed: ${err.message}.`, err);
    }
    if (err instanceof UnpricedModelError) return finish("failed", "unpriced_model", err.message, err);
    return finish("failed", "internal_error", undefined, err);
  }

  // -------------------------------------------------------------------------------------------

  async function runToolCall(call: ToolCallBlock): Promise<ToolResultBlock> {
    const tool = byName.get(call.name);
    const started = performance.now();
    // A guarded call waits for a person. That wait is reported on its own (waitMs), so durationMs
    // is the time the tool itself took and a slow approver doesn't look like a slow agent.
    let waitMs = 0;
    const waited = (ms: number) => {
      waitMs += ms;
      approvalWaitMs += ms;
    };
    await emit({
      type: "tool_started",
      callId: call.id,
      name: call.name,
      kind: tool?.kind ?? "read",
      input: call.input,
    });
    const done = async (
      result: ToolResultBlock,
      payload: { ok: boolean; result?: unknown; error?: { code: string; message: string } },
    ) => {
      await emit({
        type: "tool_finished",
        callId: call.id,
        name: call.name,
        ...payload,
        durationMs: Math.max(0, Math.round(performance.now() - started - waitMs)),
        ...(waitMs > 0 ? { waitMs: Math.round(waitMs) } : {}),
      });
      return result;
    };
    const fail = (code: string, message: string, extra?: Record<string, unknown>) =>
      done(errorResult(call.id, code, message, extra), { ok: false, error: { code, message } });

    if (!tool) return fail("unknown_tool", `There is no tool named ${call.name}.`);

    // D5: validate before anything runs.
    const parsed = tool.input.safeParse(call.input);
    if (!parsed.success) {
      return fail("invalid_input", "The input doesn't match the tool's schema. Fix it and call the tool again.", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const ctx: ToolContext = {
      db,
      storeId,
      now: clock(),
      idempotencyKey: `${runId}:${call.id}`,
      actor: "agent",
    };

    try {
      // D18: at draft_only, writes and guarded tools other than reply_to_customer are refused here,
      // before anything runs or is proposed. Test: test/support.test.ts ("agent level").
      const refusal = await agentLevelRefusal(db, storeId, tool);
      if (refusal) return await fail(refusal.code, refusal.message, { agentLevel: refusal.level });
      if (tool.kind !== "guarded") {
        const result = await tool.run(ctx, parsed.data);
        return done({ type: "tool_result", id: call.id, content: json(result), isError: false }, { ok: true, result });
      }
      return await runGuarded(call, tool, ctx, parsed.data, done, fail, waited);
    } catch (err) {
      if (err instanceof StoreError) return fail(err.code, err.message);
      throw err; // unexpected: fails the run
    }
  }

  async function runGuarded(
    call: ToolCallBlock,
    tool: ToolDef,
    ctx: ToolContext,
    input: Record<string, unknown>,
    done: (
      r: ToolResultBlock,
      p: { ok: boolean; result?: unknown; error?: { code: string; message: string } },
    ) => Promise<ToolResultBlock>,
    fail: (code: string, message: string) => Promise<ToolResultBlock>,
    waited: (ms: number) => void,
  ): Promise<ToolResultBlock> {
    // D4: never run directly. Preview (StoreError -> error result), store, ask a person.
    const preview = await tool.preview!(ctx, input);
    const action = await createPendingAction(db, {
      storeId,
      runId,
      source: opts.source ?? "chat",
      tool: tool.name,
      input,
      summary: preview.summary,
      details: preview.details,
      now: ctx.now,
      ttlMs: opts.actionTtlMs,
    });
    await emit({ type: "approval_requested", actionId: action.id, callId: call.id, tool: tool.name, input, preview });

    const askedAt = performance.now();
    const answer = await waitForApproval(
      {
        runId,
        actionId: action.id,
        callId: call.id,
        tool: tool.name,
        input,
        preview,
        expiresAt: action.expiresAt,
      },
      // Stopped while waiting: the wait still counts as the approver's time, not the agent's.
      () => waited(performance.now() - askedAt),
    );
    waited(performance.now() - askedAt);
    const decision = typeof answer === "string" ? answer : answer.decision;
    const decidedBy = (typeof answer === "string" ? undefined : answer.decidedBy) ?? "staff";
    const editedText = typeof answer === "string" ? undefined : answer.editedText;

    let outcome: DecideResult | { status: "expired" };
    let rejectedEdit: string | null = null;
    try {
      outcome = await decideAction(db, {
        storeId,
        actionId: action.id,
        decision,
        decidedBy,
        tools: opts.tools,
        now: clock(),
        editedText,
      });
    } catch (err) {
      if (!(err instanceof StoreError) || (err.code !== "conflict" && err.code !== "invalid")) throw err;
      if (err.code === "invalid") {
        // D15: the approver's edit was rejected and decided nothing. This answer is the only one the
        // run gets, so the action must not stay pending (it could be approved later from the
        // Approvals page while the model believes the call failed). Decline it: sending the draft
        // instead would send text the approver chose to replace.
        rejectedEdit = err.message;
        try {
          outcome = await decideAction(db, {
            storeId,
            actionId: action.id,
            decision: "declined",
            decidedBy,
            tools: opts.tools,
            now: clock(),
          });
        } catch (again) {
          if (!(again instanceof StoreError) || again.code !== "conflict") throw again;
          outcome = await currentOutcome(action.id);
        }
      } else {
        // Decided elsewhere (e.g. directly through the API) or expired: report what actually happened.
        outcome = await currentOutcome(action.id);
      }
    }

    if (outcome.status === "expired") {
      await emit({ type: "approval_resolved", actionId: action.id, decision: "expired", ok: false });
      return fail("expired", "The approval request expired before anyone decided. Nothing was done.");
    }
    if (outcome.status === "declined") {
      await emit({ type: "approval_resolved", actionId: action.id, decision: "declined", ok: true });
      return done(
        {
          type: "tool_result",
          id: call.id,
          content: json({
            status: "declined",
            message: rejectedEdit
              ? `The approver's edited text was rejected (${rejectedEdit}), so this action was declined. Nothing was sent or changed. Tell the staff member; they can ask for the draft again.`
              : "The staff member declined this action. It was not carried out.",
          }),
          isError: false,
        },
        { ok: true, result: { status: "declined" } },
      );
    }
    if (outcome.status === "failed") {
      const error = outcome.error ?? { code: "failed", message: "The action failed." };
      await emit({ type: "approval_resolved", actionId: action.id, decision: "approved", ok: false, error });
      return done(
        { type: "tool_result", id: call.id, content: json({ status: "failed", error }), isError: true },
        { ok: false, error },
      );
    }
    await emit({
      type: "approval_resolved",
      actionId: action.id,
      decision: "approved",
      ok: true,
      result: outcome.result,
    });
    return done(
      {
        type: "tool_result",
        id: call.id,
        content: json({ status: "executed", result: outcome.result }),
        isError: false,
      },
      { ok: true, result: outcome.result },
    );
  }

  async function currentOutcome(actionId: string): Promise<DecideResult | { status: "expired" }> {
    const current = await getPendingAction(db, storeId, actionId);
    if (!current) throw new Error(`pending action ${actionId} disappeared`);
    const stored = (current.result ?? {}) as { error?: { code: string; message: string } };
    switch (current.status) {
      case "executed":
        return { actionId, status: "executed", result: current.result };
      case "failed":
        return { actionId, status: "failed", error: stored.error };
      case "declined":
        return { actionId, status: "declined" };
      case "expired":
        return { status: "expired" };
      default:
        // approved but not finished elsewhere: don't claim it happened.
        return {
          actionId,
          status: "failed",
          error: { code: "in_progress", message: "The action is still being carried out." },
        };
    }
  }

  /** approve() raced against the abort signal. On abort the action is declined so it can't run later. */
  async function waitForApproval(request: ApprovalRequest, onStopped?: () => void): Promise<ApprovalAnswer> {
    if (!signal) return opts.approve(request);
    if (signal.aborted) throw new Stop("stopped", "aborted");
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Stop("stopped", "aborted"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([opts.approve(request), aborted]);
    } catch (err) {
      if (err instanceof Stop) {
        await decideAction(db, {
          storeId,
          actionId: request.actionId,
          decision: "declined",
          decidedBy: "system: run stopped",
          tools: opts.tools,
          now: clock(),
        }).then(
          // The trace says so too, or the card for it would keep asking for a decision.
          () =>
            emit({
              type: "approval_resolved",
              actionId: request.actionId,
              decision: "declined",
              ok: true,
              reason: "run_stopped",
            }),
          () => undefined,
        );
        onStopped?.();
      }
      throw err;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
