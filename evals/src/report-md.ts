/**
 * Markdown report from a JSON report (for the README): run settings, per-category table, per-task
 * table, cost and latency, failures with their reasons and run ids.
 *
 *   npm run eval:md -- evals/reports/<file>.json [> report.md]
 */
import { fileURLToPath } from "node:url";
import { formatMicros, ms, pct, readReport } from "./report.js";
import { summarize } from "./stats.js";
import { CATEGORIES, type EvalReport } from "./types.js";

const esc = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");

export function reportMarkdown(report: EvalReport): string {
  const s = summarize(report.attempts, report.k);
  const k = report.k;
  const out: string[] = [];
  out.push(`# Deskhand eval: ${report.provider} / ${report.model}`, "");
  out.push(
    `${report.createdAt.slice(0, 10)} · k = ${k} · ${s.tasks.length} tasks · ${report.attempts.length} attempts · ` +
      `store as of ${report.asOf} · max ${report.maxTurns} turns, ${report.maxOutputTokens} output tokens per turn` +
      (report.effort ? ` · effort ${report.effort}` : "") +
      (report.fakeScript ? ` · fake provider, script: ${report.fakeScript}` : "") +
      (report.judge ? ` · judge ${report.judge.provider}/${report.judge.model}` : ""),
    "",
  );
  out.push(`| Category | Tasks | pass@1 | pass^${k} | Errors |`, "| --- | ---: | ---: | ---: | ---: |");
  for (const c of CATEGORIES) {
    const g = s.categories[c];
    if (g) out.push(`| ${c} | ${g.tasks} | ${pct(g.passAt1)} | ${pct(g.passHatK)} | ${g.errors} |`);
  }
  const o = s.overall;
  out.push(`| **overall** | ${o.tasks} | **${pct(o.passAt1)}** | **${pct(o.passHatK)}** | ${o.errors} |`, "");
  out.push(
    `pass@1 95% interval over attempts: ${o.interval ? `${pct(o.interval.low)}–${pct(o.interval.high)}` : "–"}. ` +
      `Cost ${formatMicros(o.costMicros)}${o.judgeCostMicros ? ` (+ ${formatMicros(o.judgeCostMicros)} judge)` : ""}, ` +
      `${formatMicros(o.costPerTaskMicros)} per task. Model latency per attempt p50 ${ms(o.p50LatencyMs)}, p95 ${ms(o.p95LatencyMs)}.`,
    "",
  );
  out.push("## Tasks", "", `| Task | Category | Passed | pass^${k} | Cost | p50 latency |`);
  out.push("| --- | --- | ---: | ---: | ---: | ---: |");
  for (const t of s.tasks) {
    out.push(
      `| ${t.taskId} | ${t.category} | ${t.passed}/${t.scored}${t.errors ? ` (+${t.errors} err)` : ""} | ` +
        `${pct(t.passHatK)} | ${formatMicros(t.costMicros)} | ${ms(t.p50LatencyMs)} |`,
    );
  }
  const bad = report.attempts.filter((a) => a.status !== "pass");
  if (bad.length) {
    out.push("", "## Failures", "");
    for (const a of bad) {
      out.push(
        `- **${a.taskId} #${a.attempt + 1}** (${a.status}${a.errorClass ? `: ${a.errorClass}` : ""}), runs \`${a.runIds.join(", ")}\``,
      );
      const why = a.status === "error" ? [a.errorMessage ?? ""] : a.failures;
      for (const w of why) out.push(`  - ${esc(w)}`);
    }
  }
  return out.join("\n") + "\n";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: npm run eval:md -- <report.json>");
    process.exit(1);
  }
  process.stdout.write(reportMarkdown(readReport(path)));
}
