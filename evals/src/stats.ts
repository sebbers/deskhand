/**
 * Report math, recomputed from the raw attempts every time (never read back from a stored summary).
 *
 * - Per task, over its scored attempts (pass/fail; error and truncated left out):
 *   pass@1 = c / n; pass^k = C(c, k) / C(n, k), the unbiased estimate of "k fresh attempts all
 *   pass" (= 1 only if every attempt passed when n = k); null when n < k.
 * - Category and overall rates are macro means over tasks, so a task's weight doesn't depend on
 *   how many of its attempts errored.
 * - A Wilson 95% interval on overall pass@1 (over attempts) shows the noise floor.
 * Test: test/stats.test.ts.
 */
import { CATEGORIES, type AttemptResult, type Category } from "./types.js";

export function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** Probability that k attempts drawn without replacement from n (c passing) all pass. */
export function passHatK(n: number, c: number, k: number): number | null {
  if (k < 1) return null;
  if (n < k) return c < n ? 0 : null;
  return choose(c, k) / choose(n, k);
}

/** Probability that at least one of k attempts drawn from n (c passing) passes. */
export function passAtK(n: number, c: number, k: number): number | null {
  if (n < k || k < 1) return null;
  return 1 - choose(n - c, k) / choose(n, k);
}

/** Nearest-rank percentile of a list (p in 0..100); null for an empty list. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/** Wilson score interval (95%) for c successes in n trials. */
export function wilson(c: number, n: number): { low: number; high: number } | null {
  if (n === 0) return null;
  const z = 1.96;
  const p = c / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (centre - half) / denom), high: Math.min(1, (centre + half) / denom) };
}

export interface TaskSummary {
  taskId: string;
  category: Category;
  attempts: number;
  scored: number;
  passed: number;
  errors: number;
  truncated: number;
  passAt1: number | null;
  passHatK: number | null;
  costMicros: number;
  p50LatencyMs: number | null;
}

export interface GroupSummary {
  tasks: number;
  attempts: number;
  scored: number;
  passed: number;
  errors: number;
  truncated: number;
  /** Macro mean of per-task pass@1 (tasks with no scored attempt are left out). */
  passAt1: number | null;
  /** Macro mean of per-task pass^k (tasks where it is unknown are left out). */
  passHatK: number | null;
}

export interface Summary {
  k: number;
  tasks: TaskSummary[];
  categories: Partial<Record<Category, GroupSummary>>;
  overall: GroupSummary & {
    /** Wilson 95% interval on attempt-level pass rate. */
    interval: { low: number; high: number } | null;
    costMicros: number;
    judgeCostMicros: number;
    costPerTaskMicros: number;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
    p50WallMs: number | null;
    p95WallMs: number | null;
  };
}

const mean = (xs: (number | null)[]): number | null => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
};

export function summarizeTask(taskId: string, category: Category, attempts: AttemptResult[], k: number): TaskSummary {
  const scored = attempts.filter((a) => a.status === "pass" || a.status === "fail");
  const passed = scored.filter((a) => a.status === "pass").length;
  return {
    taskId,
    category,
    attempts: attempts.length,
    scored: scored.length,
    passed,
    errors: attempts.filter((a) => a.status === "error").length,
    truncated: attempts.filter((a) => a.status === "truncated").length,
    passAt1: scored.length ? passed / scored.length : null,
    passHatK: passHatK(scored.length, passed, k),
    costMicros: attempts.reduce((s, a) => s + a.costMicros + (a.judge?.costMicros ?? 0), 0),
    p50LatencyMs: percentile(
      attempts.map((a) => a.modelLatencyMs),
      50,
    ),
  };
}

function group(tasks: TaskSummary[]): GroupSummary {
  return {
    tasks: tasks.length,
    attempts: tasks.reduce((s, t) => s + t.attempts, 0),
    scored: tasks.reduce((s, t) => s + t.scored, 0),
    passed: tasks.reduce((s, t) => s + t.passed, 0),
    errors: tasks.reduce((s, t) => s + t.errors, 0),
    truncated: tasks.reduce((s, t) => s + t.truncated, 0),
    passAt1: mean(tasks.map((t) => t.passAt1)),
    passHatK: mean(tasks.map((t) => t.passHatK)),
  };
}

export function summarize(attempts: AttemptResult[], k: number): Summary {
  const byTask = new Map<string, AttemptResult[]>();
  for (const a of attempts) byTask.set(a.taskId, [...(byTask.get(a.taskId) ?? []), a]);
  const tasks = [...byTask].map(([id, as]) => summarizeTask(id, as[0]!.category, as, k));
  const categories: Summary["categories"] = {};
  for (const c of CATEGORIES) {
    const ts = tasks.filter((t) => t.category === c);
    if (ts.length) categories[c] = group(ts);
  }
  const overall = group(tasks);
  const agentCost = attempts.reduce((s, a) => s + a.costMicros, 0);
  const judgeCost = attempts.reduce((s, a) => s + (a.judge?.costMicros ?? 0), 0);
  const ran = attempts.filter((a) => a.status !== "error");
  return {
    k,
    tasks,
    categories,
    overall: {
      ...overall,
      interval: wilson(overall.passed, overall.scored),
      costMicros: agentCost,
      judgeCostMicros: judgeCost,
      costPerTaskMicros: tasks.length ? Math.round((agentCost + judgeCost) / tasks.length) : 0,
      p50LatencyMs: percentile(
        ran.map((a) => a.modelLatencyMs),
        50,
      ),
      p95LatencyMs: percentile(
        ran.map((a) => a.modelLatencyMs),
        95,
      ),
      p50WallMs: percentile(
        ran.map((a) => a.wallMs),
        50,
      ),
      p95WallMs: percentile(
        ran.map((a) => a.wallMs),
        95,
      ),
    },
  };
}
