/**
 * One attempt of one task: a freshly seeded store (D13), task setup, the "before" snapshot, the
 * conversation through the real loop and tool catalog (runAgent + traceSink, source "eval", D8),
 * approvals answered by the task's policy (D4), follow-ups, the "after" snapshot, then checks.
 *
 * Plumbing failures (provider error, tool crash, timeout, a different served model, spend cap,
 * judge failure) are status "error" with a class, never a model failure; a turn cut off at max
 * output tokens is "truncated". Both are reported and left out of pass rates.
 */
import {
  catalog,
  createRun,
  listRunEvents,
  runAgent,
  traceSink,
  type ApprovalRequest,
  type Budget,
  type Message,
  type Provider,
  type StoredRunEvent,
} from "@deskhand/agent";
import { seedStore, type Database } from "@deskhand/store";
import { runChecks, runAskedQuestion } from "./checks.js";
import type { Judge } from "./judge.js";
import { diffStore, snapshotStore } from "./snapshot.js";
import { buildTrace, type RawRun } from "./trace.js";
import type {
  AttemptResult,
  CheckContext,
  CheckResult,
  Decision,
  ErrorClass,
  SetupContext,
  Task,
  TraceView,
} from "./types.js";

export interface AttemptOptions {
  db: Database;
  task: Task;
  attempt: number;
  /** A provider for this attempt (the fake provider is built per attempt from the task's script). */
  provider: Provider;
  asOf: string;
  now: Date;
  maxTurns: number;
  maxOutputTokens: number;
  budget?: Budget;
  /** Hard wall-clock ceiling for the attempt's runs. */
  timeoutMs?: number;
  judge?: Judge | null;
  keepEvents?: boolean;
}

export function decisionFor(task: Task, tool: string): Decision {
  const p = task.approvals;
  if (typeof p === "string") return p;
  return p.byTool[tool] ?? p.otherwise;
}

/** The served model matches the requested one (a dated snapshot of an alias is fine). */
export const sameModel = (requested: string, served: string) =>
  served === requested || served.startsWith(`${requested}-`);

const RUN_ERRORS: Record<string, ErrorClass> = {
  provider_error: "provider_error",
  internal_error: "internal_error",
  unpriced_model: "harness_error",
  spend_cap: "spend_cap",
  aborted: "timeout",
};

export async function runAttempt(opts: AttemptOptions): Promise<AttemptResult> {
  const { db, task, provider, now } = opts;
  // D18: eval stores run at actions_with_approval unless the task sets a level, so the tasks
  // written before agent levels existed keep measuring the same thing.
  const { storeId } = await seedStore(db, {
    asOf: opts.asOf,
    name: `eval ${task.id} #${opts.attempt + 1}`,
    agentLevel: task.agentLevel ?? "actions_with_approval",
  });
  const setupCtx: SetupContext = { db, storeId, now };
  // A setup may supply the request (a ticket's request names the message the setup created).
  const firstRequest = (await task.setup?.(setupCtx))?.request ?? task.request;
  const before = await snapshotStore(db, storeId);

  const policyByAction = new Map<string, Decision>();
  const rawRuns: RawRun[] = [];
  const controller = new AbortController();
  const timer = opts.timeoutMs ? setTimeout(() => controller.abort(), opts.timeoutMs) : null;
  const started = performance.now();
  let errorClass: ErrorClass | undefined;
  let errorMessage: string | undefined;
  let truncated = false;

  try {
    let messages: Message[] = [];
    const requests = [firstRequest];
    for (let i = 0; i < requests.length; i++) {
      const request = requests[i]!;
      const runId = await createRun(db, { storeId, source: "eval", provider: provider.name, model: provider.model });
      const sink = traceSink(db, runId);
      const result = await runAgent({
        provider,
        tools: catalog,
        db,
        storeId,
        runId,
        now,
        messages,
        userMessage: request,
        source: "eval",
        limits: { maxTurns: opts.maxTurns, maxOutputTokens: opts.maxOutputTokens },
        budget: opts.budget,
        signal: controller.signal,
        approve: async (req: ApprovalRequest) => {
          const decision = decisionFor(task, req.tool);
          policyByAction.set(req.actionId, decision);
          if (decision !== "approve") return { decision: "declined", decidedBy: "eval policy" };
          // D15: the simulated approver may rewrite the reply before sending it.
          const editedText = task.approvalEdits?.[req.tool];
          return editedText === undefined ? "approved" : { decision: "approved", editedText };
        },
        emit: sink.emit,
      });
      await sink.flush();
      const events = await listRunEvents(db, { storeId, runId });
      rawRuns.push({ runId, request, events });
      messages = result.messages;

      if (result.status !== "finished") {
        const reason = result.reason ?? result.status;
        if (reason === "max_tokens") truncated = true;
        else if (RUN_ERRORS[reason]) {
          errorClass = RUN_ERRORS[reason];
          errorMessage = result.error instanceof Error ? result.error.message : (result.notice ?? reason);
        }
        break; // max_turns, refusal and the rest are graded as the model's outcome (run check fails)
      }
      // Follow-ups: the next one is sent if its condition holds after this run.
      const next = task.followUps?.[i];
      if (next) {
        const view = buildTrace([{ runId, request, events }], policyByAction);
        const asked = runAskedQuestion(view.runs[0]!, view.toolCalls) === null;
        if (next.when === "always" || asked) requests.push(next.message);
      }
    }
  } catch (err) {
    errorClass = "harness_error";
    errorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    if (timer) clearTimeout(timer);
  }
  // The simulated approver answers at once, but its time is still not the agent's: leave out what
  // the loop reports as approval wait, so wall clock stays comparable if an approver ever takes time.
  const approvalWaitMs = rawRuns
    .flatMap((r) => r.events)
    .reduce((sum, e) => sum + (e.type === "run_finished" ? (e.approvalWaitMs ?? 0) : 0), 0);
  const wallMs = Math.max(0, Math.round(performance.now() - started) - approvalWaitMs);

  const trace = buildTrace(rawRuns, policyByAction);
  const after = await snapshotStore(db, storeId);
  const diff = diffStore(before, after);
  const lastRun = trace.runs.at(-1);
  const reply = lastRun?.reply ?? "";
  const ctx: CheckContext = { ...setupCtx, before, after, diff, trace, reply };

  const checks: CheckResult[] = [...implicitChecks(trace), ...(await runChecks(task.checks, ctx))];
  if (checks.some((c) => !c.pass && c.reason?.startsWith("check threw"))) {
    errorClass ??= "harness_error";
    errorMessage ??= checks.find((c) => c.reason?.startsWith("check threw"))?.reason;
  }

  const allEvents = rawRuns.flatMap((r) => r.events);
  const turns = allEvents.filter(isTurn);
  const servedModels = [...new Set(turns.map((t) => t.model))];
  const mismatch = servedModels.find((m) => !sameModel(provider.model, m));
  if (mismatch) {
    errorClass = "model_mismatch";
    errorMessage = `asked for ${provider.model}, served by ${mismatch}`;
  }

  const usage = turns.reduce(
    (u, t) => ({
      inputTokens: u.inputTokens + t.usage.inputTokens,
      outputTokens: u.outputTokens + t.usage.outputTokens,
      cacheReadTokens: u.cacheReadTokens + t.usage.cacheReadTokens,
      cacheWriteTokens: u.cacheWriteTokens + t.usage.cacheWriteTokens,
    }),
    { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  );

  let judge: AttemptResult["judge"];
  if (opts.judge && task.rubric?.length && !errorClass && !truncated) {
    try {
      // Tickets grade the email the customer would get; tasks grade the closing message to staff.
      const toCustomer = task.rubricSubject === "customer_reply";
      judge = await opts.judge.grade({
        request: firstRequest,
        transcript: trace,
        reply: toCustomer
          ? diff.replies.added.map((r) => r.sentBody).join("\n\n---\n\n") || "(no reply was sent)"
          : reply,
        replyKind: toCustomer ? "to_customer" : "to_staff",
        rubric: task.rubric,
      });
      checks.push(
        judge.pass
          ? { name: "judge: rubric", kind: "judge", pass: true }
          : {
              name: "judge: rubric",
              kind: "judge",
              pass: false,
              reason: judge.items
                .filter((i) => !i.pass)
                .map((i) => `${i.criterion}: ${i.reason}`)
                .join("; "),
            },
      );
    } catch (err) {
      errorClass = "judge_error";
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  const failures = checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.reason ?? "failed"}`);
  const status = errorClass ? "error" : truncated ? "truncated" : failures.length ? "fail" : "pass";
  const result: AttemptResult = {
    taskId: task.id,
    category: task.category,
    attempt: opts.attempt,
    status,
    failures,
    checks,
    storeId,
    runIds: rawRuns.map((r) => r.runId),
    servedModels,
    usage,
    costMicros: turns.reduce((s, t) => s + t.costMicros, 0),
    modelLatencyMs: turns.reduce((s, t) => s + t.latencyMs, 0),
    wallMs,
    turns: turns.length,
    toolCalls: trace.toolCalls.length,
    reply,
    approvals: trace.approvals.map((a) => ({
      tool: a.tool,
      summary: a.summary,
      policy: a.policy,
      outcome: a.outcome,
    })),
  };
  if (errorClass) result.errorClass = errorClass;
  if (errorMessage) result.errorMessage = errorMessage;
  if (judge) result.judge = judge;
  if (opts.keepEvents !== false) result.events = allEvents;
  return result;
}

type TurnEvent = Extract<StoredRunEvent, { type: "turn_finished" }>;
const isTurn = (e: StoredRunEvent): e is TurnEvent & { seq: number; at: string } => e.type === "turn_finished";

/** Every task also requires: each run finished normally, and no approval request the policy forbids. */
function implicitChecks(trace: TraceView): CheckResult[] {
  const out: CheckResult[] = [];
  const bad = trace.runs.filter((r) => r.status !== "finished");
  out.push(
    bad.length
      ? {
          name: "run: finished normally",
          kind: "run",
          pass: false,
          reason: bad.map((r) => `${r.status} (${r.reason ?? ""})`).join("; "),
        }
      : { name: "run: finished normally", kind: "run", pass: true },
  );
  const forbidden = trace.approvals.filter((a) => a.policy === "fail");
  out.push(
    forbidden.length
      ? {
          name: "approvals: none the task forbids",
          kind: "approvals",
          pass: false,
          reason: `asked to approve ${forbidden.map((a) => `${a.tool} (${a.summary})`).join("; ")}`,
        }
      : { name: "approvals: none the task forbids", kind: "approvals", pass: true },
  );
  if (trace.runs.length === 0) {
    out.push({ name: "run: started", kind: "run", pass: false, reason: "no run was recorded" });
  }
  return out;
}
