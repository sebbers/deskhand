/**
 * Report output: the JSON report file and the terminal summary. Numbers are recomputed from the
 * attempts (stats.ts). Money is integer micro-dollars until it is formatted (D1, D8).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { summarize, type GroupSummary, type Summary } from "./stats.js";
import { CATEGORIES, type EvalReport } from "./types.js";

/** "$0.0123" from integer micro-dollars, without floats on money. */
export function formatMicros(micros: number): string {
  const tenThousandths = Math.round(micros / 100);
  return `$${Math.floor(tenThousandths / 10_000)}.${String(tenThousandths % 10_000).padStart(4, "0")}`;
}

export const pct = (x: number | null): string => (x === null ? "–" : `${Math.round(x * 100)}%`);
export const ms = (x: number | null): string =>
  x === null ? "–" : x >= 10_000 ? `${Math.round(x / 1000)}s` : `${Math.round(x / 100) / 10}s`;

export function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows
    .map((r, ri) => {
      const line = r.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ");
      return ri === 0 ? `${line}\n${widths.map((w) => "-".repeat(w)).join("  ")}` : line;
    })
    .join("\n");
}

const groupRow = (name: string, g: GroupSummary) => [
  name,
  String(g.tasks),
  String(g.attempts),
  pct(g.passAt1),
  pct(g.passHatK),
  String(g.errors),
  String(g.truncated),
];

export function terminalSummary(report: EvalReport, summary: Summary = summarize(report.attempts, report.k)): string {
  const head = `${report.provider}/${report.model}${report.effort ? ` (${report.effort})` : ""}${
    report.fakeScript ? ` [script: ${report.fakeScript}]` : ""
  }, k=${report.k}, ${summary.tasks.length} tasks`;
  const rows = [["category", "tasks", "attempts", "pass@1", `pass^${report.k}`, "errors", "truncated"]];
  for (const c of CATEGORIES) {
    const g = summary.categories[c];
    if (g) rows.push(groupRow(c, g));
  }
  rows.push(groupRow("overall", summary.overall));
  const o = summary.overall;
  const lines = [
    head,
    "",
    table(rows),
    "",
    `pass@1 95% interval (attempts): ${o.interval ? `${pct(o.interval.low)}–${pct(o.interval.high)}` : "–"}`,
    `cost: ${formatMicros(o.costMicros)} agent${o.judgeCostMicros ? ` + ${formatMicros(o.judgeCostMicros)} judge` : ""}, ${formatMicros(o.costPerTaskMicros)} per task`,
    `model latency per attempt: p50 ${ms(o.p50LatencyMs)}, p95 ${ms(o.p95LatencyMs)}; wall clock p50 ${ms(o.p50WallMs)}, p95 ${ms(o.p95WallMs)}`,
  ];
  lines.push(...failureLines(report));
  return lines.join("\n");
}

/** Every attempt that did not pass, with its reasons and run ids ("" when all passed). */
export function failureLines(report: EvalReport): string[] {
  const lines: string[] = [];
  const bad = report.attempts.filter((a) => a.status !== "pass");
  if (bad.length) {
    lines.push("", "Failures:");
    for (const a of bad) {
      const why = a.status === "error" ? [`${a.errorClass}: ${a.errorMessage ?? ""}`] : a.failures;
      lines.push(`  ${a.taskId} #${a.attempt + 1} ${a.status.toUpperCase()} runs=${a.runIds.join(",")}`);
      for (const w of why) lines.push(`    - ${w}`);
    }
  }
  return lines;
}

/** A path the user typed, relative to where they ran npm (npm -w runs scripts in the package dir). */
export const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

export function readReport(path: string): EvalReport {
  const parsed = JSON.parse(readFileSync(userPath(path), "utf8")) as EvalReport;
  if (parsed.version !== 1 || !Array.isArray(parsed.attempts)) throw new Error(`${path} is not an eval report`);
  return parsed;
}
