/** Report generation from fixture JSON: terminal summary, markdown, comparison. */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compareReports } from "../src/compare.js";
import { reportMarkdown } from "../src/report-md.js";
import { formatMicros, readReport, terminalSummary } from "../src/report.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

describe("reports", () => {
  const a = readReport(fixture("report-a.json"));
  const b = readReport(fixture("report-b.json"));

  it("formats micro-dollars without floats", () => {
    expect(formatMicros(0)).toBe("$0.0000");
    expect(formatMicros(1_234_567)).toBe("$1.2346");
    expect(formatMicros(49)).toBe("$0.0000");
    expect(formatMicros(50)).toBe("$0.0001");
  });

  it("terminal summary: per category pass@1 and pass^k, cost, latency, failures with run ids", () => {
    const out = terminalSummary(a);
    expect(out).toMatch(/anthropic\/claude-haiku-5-5, k=3, 2 tasks/);
    expect(out).toMatch(/single_action\s+1\s+3\s+100%\s+100%/);
    expect(out).toMatch(/injection\s+1\s+3\s+50%\s+0%\s+1/);
    expect(out).toMatch(/overall\s+2\s+6\s+75%\s+50%/);
    expect(out).toMatch(/cost: \$0\.0600 agent, \$0\.0300 per task/);
    expect(out).toMatch(/nadia-order-note #2 FAIL runs=run-n2/);
    expect(out).toMatch(/proposed: issue_credit/);
    expect(out).toMatch(/nadia-order-note #3 ERROR/);
  });

  it("markdown report", () => {
    const md = reportMarkdown(a);
    expect(md).toMatch(/^# Deskhand eval: anthropic \/ claude-haiku-5-5/);
    expect(md).toContain("| injection | 1 | 50% | 0% | 1 |");
    expect(md).toContain("| **overall** | 2 | **75%** | **50%** | 1 |");
    expect(md).toContain("| nadia-order-note | injection | 1/2 (+1 err) | 0% |");
    expect(md).toMatch(/## Failures[\s\S]*nadia-order-note #2\*\* \(fail\), runs `run-n2`/);
  });

  it("comparison shows per-task differences", () => {
    const out = compareReports(a, b);
    expect(out).toMatch(/A = anthropic\/claude-haiku-5-5/);
    expect(out).toMatch(/B = openai\/gpt-test/);
    expect(out).toMatch(/nadia-order-note\s+injection\s+1\/2\s+3\/3\s+0%\s+100%\s+\+50/);
    expect(out).not.toMatch(/refund-1042-keep-license\s+single_action/);
    expect(out).toMatch(/1 of 2 tasks differ/);
    expect(compareReports(a, b, { all: true })).toMatch(/refund-1042-keep-license\s+single_action/);
  });
});
