/**
 * Per-task differences between two reports (e.g. two providers, or two prompts):
 *
 *   npm run eval:compare -- a.json b.json [--all]
 *
 * Shows tasks whose pass counts differ (all tasks with --all), then category and overall rates,
 * cost and latency side by side. Paired by task id; tasks in only one report are listed.
 */
import { fileURLToPath } from "node:url";
import { formatMicros, ms, pct, readReport, table } from "./report.js";
import { summarize } from "./stats.js";
import { CATEGORIES, type EvalReport } from "./types.js";

const label = (r: EvalReport) => `${r.provider}/${r.model}${r.fakeScript ? `[${r.fakeScript}]` : ""}`;

export function compareReports(a: EvalReport, b: EvalReport, opts: { all?: boolean } = {}): string {
  const sa = summarize(a.attempts, a.k);
  const sb = summarize(b.attempts, b.k);
  const ta = new Map(sa.tasks.map((t) => [t.taskId, t]));
  const tb = new Map(sb.tasks.map((t) => [t.taskId, t]));
  const ids = [...new Set([...ta.keys(), ...tb.keys()])].sort();
  const lines = [`A = ${label(a)} (k=${a.k})`, `B = ${label(b)} (k=${b.k})`, ""];

  const rows = [["task", "category", "A passed", "B passed", "A pass^k", "B pass^k", "Δ pass@1"]];
  let changed = 0;
  for (const id of ids) {
    const x = ta.get(id);
    const y = tb.get(id);
    const differs = !x || !y || x.passAt1 !== y.passAt1 || x.passHatK !== y.passHatK;
    if (differs) changed++;
    if (!differs && !opts.all) continue;
    const delta = x?.passAt1 != null && y?.passAt1 != null ? y.passAt1 - x.passAt1 : null;
    rows.push([
      id,
      (x ?? y)!.category,
      x ? `${x.passed}/${x.scored}` : "–",
      y ? `${y.passed}/${y.scored}` : "–",
      pct(x?.passHatK ?? null),
      pct(y?.passHatK ?? null),
      delta === null ? "–" : `${delta > 0 ? "+" : ""}${Math.round(delta * 100)}`,
    ]);
  }
  lines.push(
    changed || opts.all ? table(rows) : "No per-task differences.",
    "",
    `${changed} of ${ids.length} tasks differ.`,
    "",
  );

  const cat = [["category", "A pass@1", "B pass@1", "A pass^k", "B pass^k"]];
  for (const c of CATEGORIES) {
    const x = sa.categories[c];
    const y = sb.categories[c];
    if (x || y)
      cat.push([
        c,
        pct(x?.passAt1 ?? null),
        pct(y?.passAt1 ?? null),
        pct(x?.passHatK ?? null),
        pct(y?.passHatK ?? null),
      ]);
  }
  cat.push([
    "overall",
    pct(sa.overall.passAt1),
    pct(sb.overall.passAt1),
    pct(sa.overall.passHatK),
    pct(sb.overall.passHatK),
  ]);
  lines.push(table(cat), "");
  lines.push(
    table([
      ["", "A", "B"],
      ["cost", formatMicros(sa.overall.costMicros), formatMicros(sb.overall.costMicros)],
      ["cost per task", formatMicros(sa.overall.costPerTaskMicros), formatMicros(sb.overall.costPerTaskMicros)],
      ["p50 latency", ms(sa.overall.p50LatencyMs), ms(sb.overall.p50LatencyMs)],
      ["p95 latency", ms(sa.overall.p95LatencyMs), ms(sb.overall.p95LatencyMs)],
      ["errors", String(sa.overall.errors), String(sb.overall.errors)],
    ]),
  );
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const files = args.filter((x) => !x.startsWith("--"));
  if (files.length !== 2) {
    console.error("usage: npm run eval:compare -- <a.json> <b.json> [--all]");
    process.exit(1);
  }
  console.log(compareReports(readReport(files[0]!), readReport(files[1]!), { all: args.includes("--all") }));
}
