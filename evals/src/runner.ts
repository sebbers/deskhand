/**
 * The eval runner as a library (the CLI in run.ts and the tests both use it): select tasks, run
 * k attempts of each with limited concurrency, each in its own freshly seeded store, and return a
 * report. Also the pre-run cost ceiling for real providers.
 */
import {
  catalog,
  fakeProvider,
  SYSTEM_PROMPT,
  toToolSpecs,
  type Budget,
  type FakeTurn,
  type ModelPrice,
  type Provider,
} from "@deskhand/agent";
import type { Database } from "@deskhand/store";
import { runAttempt } from "./attempt.js";
import type { Judge } from "./judge.js";
import { say } from "./script.js";
import type { AttemptResult, Category, EvalReport, Task } from "./types.js";

export const EVAL_AS_OF = "2026-11-20";
/** The store clock for every attempt: mid-afternoon on the asOf day (SEED.md prorations assume this day). */
export const EVAL_NOW = new Date(`${EVAL_AS_OF}T15:00:00Z`);

/** "reference" (each task's script), "wrong:<name>" (that wrong script where a task has it), "null" (just says "Done."). */
export type FakeScriptChoice = "reference" | "null" | `wrong:${string}`;

export const NULL_SCRIPT: FakeTurn[] = [say("Done."), say("Done.")];

export function scriptFor(task: Task, choice: FakeScriptChoice): FakeTurn[] | null {
  if (choice === "reference") return task.script;
  if (choice === "null") return NULL_SCRIPT;
  const name = choice.slice("wrong:".length);
  if (name === "*") return Object.values(task.wrongScripts ?? {})[0] ?? null;
  return task.wrongScripts?.[name] ?? null;
}

/** `--tasks a,b*` (ids, * wildcard) and `--category c`. */
export function selectTasks(all: readonly Task[], opts: { tasks?: string; category?: Category }): Task[] {
  const patterns = (opts.tasks ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`));
  return all.filter(
    (t) =>
      (!opts.category || t.category === opts.category) && (!patterns.length || patterns.some((re) => re.test(t.id))),
  );
}

export interface EstimateInput {
  tasks: readonly Task[];
  k: number;
  maxTurns: number;
  maxOutputTokens: number;
  price: ModelPrice;
  /** Input tokens assumed per model turn; default: system prompt + tools + a history allowance. */
  inputTokensPerTurn?: number;
}

/** A rough token count for the fixed prefix (system prompt + tool specs), erring high (3 chars/token). */
export function prefixTokenEstimate(): number {
  return Math.ceil((SYSTEM_PROMPT.length + JSON.stringify(toToolSpecs(catalog)).length) / 3);
}

/**
 * Worst-case cost in micro-dollars: every run of every attempt uses all its turns, every turn the
 * full output budget, and no prompt caching. Real runs cost far less; this is the ceiling shown
 * before a paid run.
 */
export function estimateMaxCostMicros(e: EstimateInput): { micros: number; turns: number; inputTokensPerTurn: number } {
  const inputTokensPerTurn = e.inputTokensPerTurn ?? prefixTokenEstimate() + 8_000;
  const runs = e.tasks.reduce((s, t) => s + 1 + (t.followUps?.length ?? 0), 0);
  const turns = e.k * runs * e.maxTurns;
  const perTurn =
    BigInt(inputTokensPerTurn) * BigInt(e.price.input) + BigInt(e.maxOutputTokens) * BigInt(e.price.output);
  const micros = Number((BigInt(turns) * perTurn + 999_999n) / 1_000_000n);
  return { micros, turns, inputTokensPerTurn };
}

export interface RunEvalOptions {
  db: Database;
  tasks: readonly Task[];
  k: number;
  concurrency: number;
  /** A provider per attempt. For the fake provider, built from the task's script. */
  provider: { name: string; model: string; effort?: string | null; make: (task: Task) => Provider };
  fakeScript?: FakeScriptChoice | null;
  maxTurns: number;
  maxOutputTokens: number;
  budget?: Budget;
  timeoutMs?: number;
  judge?: { judge: Judge; provider: string; model: string } | null;
  keepEvents?: boolean;
  onAttempt?: (a: AttemptResult) => void;
}

export async function runEval(opts: RunEvalOptions): Promise<EvalReport> {
  const jobs = opts.tasks.flatMap((task) => Array.from({ length: opts.k }, (_, attempt) => ({ task, attempt })));
  const results: AttemptResult[] = new Array(jobs.length);
  let next = 0;
  let stopped = false; // set when the spend cap is hit: nothing more is started

  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= jobs.length || stopped) return;
      const { task, attempt } = jobs[i]!;
      const result = await runAttempt({
        db: opts.db,
        task,
        attempt,
        provider: opts.provider.make(task),
        asOf: EVAL_AS_OF,
        now: EVAL_NOW,
        maxTurns: opts.maxTurns,
        maxOutputTokens: opts.maxOutputTokens,
        budget: opts.budget,
        timeoutMs: opts.timeoutMs,
        judge: opts.judge?.judge ?? null,
        keepEvents: opts.keepEvents,
      });
      if (result.errorClass === "spend_cap") stopped = true;
      results[i] = result;
      opts.onAttempt?.(result);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, jobs.length)) }, worker));

  return {
    version: 1,
    createdAt: new Date().toISOString(),
    provider: opts.provider.name,
    model: opts.provider.model,
    effort: opts.provider.effort ?? null,
    fakeScript: opts.fakeScript ?? null,
    k: opts.k,
    asOf: EVAL_AS_OF,
    now: EVAL_NOW.toISOString(),
    maxTurns: opts.maxTurns,
    maxOutputTokens: opts.maxOutputTokens,
    judge: opts.judge ? { provider: opts.judge.provider, model: opts.judge.model } : null,
    tasks: opts.tasks.map((t) => ({ id: t.id, category: t.category, description: t.description })),
    attempts: results.filter(Boolean),
  };
}

/** The fake provider for a task under a script choice; tasks without that wrong script are skipped by the caller. */
export function fakeFor(task: Task, choice: FakeScriptChoice): Provider {
  const script = scriptFor(task, choice);
  if (!script) throw new Error(`task ${task.id} has no script ${choice}`);
  return fakeProvider(script);
}
