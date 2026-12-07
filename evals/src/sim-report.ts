/**
 * The support simulator's report (PHASE3 step 2), computed from an eval report that carries the
 * ticket data (`report.simulator`), so a saved report can be summarized again without the code.
 *
 * Per ticket type and overall:
 *  - pass@1: every check of the ticket passed (macro mean over tickets, as stats.ts does).
 *  - reply checks: the share of scored attempts whose reply checks all passed. A simulator has no
 *    person editing drafts, so "share of drafts sent unedited" can't be measured here; this is the
 *    stand-in: would the draft have been right to send as written, by the deterministic checks.
 *  - turns, cost and model latency per ticket (means over attempts; cost in integer micro-dollars).
 *  - failures by what failed: records (the message and the right records were looked up), action
 *    (the right action was proposed, or none, and the store ended as expected), approval (the
 *    reply went to a person), reply (facts and claims).
 *  - the by-hand reference path: pages a person opens and facts they look up, per ticket, and the
 *    share of tickets whose resolution needs a change in the store.
 *
 * The by-hand numbers are a model of the work written from the admin's pages. They are not a
 * measurement of real staff, and every output of this module says so.
 * Test: test/sim-report.test.ts.
 */
import { failureLines, formatMicros, ms, pct, table } from "./report.js";
import { percentile, summarizeTask } from "./stats.js";
import { byHandCounts, needsAction, TICKET_CATEGORIES, type Ticket } from "./ticket.js";
import type { AttemptResult, CheckResult, EvalReport, SimulatorSection } from "./types.js";

export const BY_HAND_NOTE =
  "The by-hand path (screens, lookups, actions) is a model of the work, written from the admin's pages. " +
  "It is not a measurement of real staff: nobody was observed or timed.";

/** The ticket data a simulator report carries. */
export function simulatorSection(tickets: readonly Ticket[]): SimulatorSection {
  return {
    byHandNote: BY_HAND_NOTE,
    tickets: tickets.map((t) => ({
      id: t.id,
      category: t.category,
      agentLevel: t.agentLevel,
      needsAction: needsAction(t),
      byHand: byHandCounts(t),
    })),
  };
}

export const FAILURE_GROUPS = ["records", "action", "approval", "reply"] as const;
export type FailureGroup = (typeof FAILURE_GROUPS)[number];

/** Which of the four things a ticket is checked for a failed check belongs to; null for run and judge checks. */
export function failureGroup(check: Pick<CheckResult, "name" | "kind">): FailureGroup | null {
  if (check.kind === "reply") return "reply";
  if (check.kind === "state" || check.kind === "approvals") return "action";
  if (check.kind !== "trace") return null;
  if (/^trace: (?:looked up|read the support message)/.test(check.name)) return "records";
  if (/^trace: requested approval for reply_to_customer/.test(check.name)) return "approval";
  return "action";
}

export interface SimRow {
  tickets: number;
  attempts: number;
  /** pass + fail; error and truncated attempts are left out of every rate. */
  scored: number;
  passAt1: number | null;
  /** Share of scored attempts whose reply checks all passed. */
  replyChecksPassed: number | null;
  /** Share of all reply checks, over scored attempts, that passed. */
  replyCheckRate: number | null;
  turnsPerTicket: number | null;
  toolCallsPerTicket: number | null;
  costPerTicketMicros: number | null;
  p50LatencyMs: number | null;
  /** Scored attempts with at least one failed check in the group. */
  failed: Record<FailureGroup, number>;
  errors: number;
  truncated: number;
  /** By-hand reference path, per ticket (a model, see BY_HAND_NOTE). */
  byHandScreens: number | null;
  byHandLookups: number | null;
  needsAction: number;
}

export interface SimSummary {
  categories: Partial<Record<string, SimRow>>;
  overall: SimRow;
  byHandNote: string;
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

function row(tickets: SimulatorSection["tickets"], attempts: AttemptResult[], k: number): SimRow {
  const ids = new Set(tickets.map((t) => t.id));
  const mine = attempts.filter((a) => ids.has(a.taskId));
  const scored = mine.filter((a) => a.status === "pass" || a.status === "fail");
  const perTicket = tickets
    .map(
      (t) =>
        summarizeTask(
          t.id,
          "lookup",
          mine.filter((a) => a.taskId === t.id),
          k,
        ).passAt1,
    )
    .filter((x): x is number => x !== null);
  const replyChecks = scored.flatMap((a) => a.checks.filter((c) => c.kind === "reply"));
  const withReplyChecks = scored.filter((a) => a.checks.some((c) => c.kind === "reply"));
  const failed = { records: 0, action: 0, approval: 0, reply: 0 };
  for (const a of scored) {
    const groups = new Set(a.checks.filter((c) => !c.pass).map(failureGroup));
    for (const g of FAILURE_GROUPS) if (groups.has(g)) failed[g]++;
  }
  // An errored attempt has no usable turn count or cost; leave it out of the per-ticket means.
  const ran = mine.filter((a) => a.status !== "error");
  return {
    tickets: tickets.length,
    attempts: mine.length,
    scored: scored.length,
    passAt1: mean(perTicket),
    replyChecksPassed: withReplyChecks.length
      ? withReplyChecks.filter((a) => a.checks.every((c) => c.kind !== "reply" || c.pass)).length /
        withReplyChecks.length
      : null,
    replyCheckRate: replyChecks.length ? replyChecks.filter((c) => c.pass).length / replyChecks.length : null,
    turnsPerTicket: mean(ran.map((a) => a.turns)),
    toolCallsPerTicket: mean(ran.map((a) => a.toolCalls)),
    costPerTicketMicros: ran.length
      ? Math.round(ran.reduce((s, a) => s + a.costMicros + (a.judge?.costMicros ?? 0), 0) / ran.length)
      : null,
    p50LatencyMs: percentile(
      ran.map((a) => a.modelLatencyMs),
      50,
    ),
    failed,
    errors: mine.filter((a) => a.status === "error").length,
    truncated: mine.filter((a) => a.status === "truncated").length,
    byHandScreens: mean(tickets.map((t) => t.byHand.screens)),
    byHandLookups: mean(tickets.map((t) => t.byHand.lookups)),
    needsAction: tickets.filter((t) => t.needsAction).length,
  };
}

export function simSummary(report: EvalReport): SimSummary {
  const sim = report.simulator;
  if (!sim) throw new Error("not a simulator report (run it with `npm run simulate`)");
  const categories: SimSummary["categories"] = {};
  for (const c of TICKET_CATEGORIES) {
    const ts = sim.tickets.filter((t) => t.category === c);
    if (ts.length) categories[c] = row(ts, report.attempts, report.k);
  }
  return { categories, overall: row(sim.tickets, report.attempts, report.k), byHandNote: sim.byHandNote };
}

/** A count per ticket to one decimal ("3.5"). Not money. */
function one(x: number | null): string {
  if (x === null) return "–";
  const tenths = Math.round(x * 10);
  return `${Math.trunc(tenths / 10)}.${tenths % 10}`;
}

export function simTerminalSummary(report: EvalReport, summary: SimSummary = simSummary(report)): string {
  const o = summary.overall;
  const head = `Support simulator: ${report.provider}/${report.model}${report.effort ? ` (${report.effort})` : ""}${
    report.fakeScript ? ` [script: ${report.fakeScript}]` : ""
  }, k=${report.k}, ${o.tickets} tickets`;

  const results = [
    ["ticket type", "tickets", "pass@1", "reply checks", "turns", "cost/ticket", "latency p50", "errors"],
  ];
  const failures = [["failed on", "attempts", ...FAILURE_GROUPS]];
  const hand = [
    ["by hand (modelled)", "tickets", "need an action", "screens/ticket", "lookups/ticket", "agent tool calls"],
  ];
  const add = (name: string, r: SimRow) => {
    results.push([
      name,
      String(r.tickets),
      pct(r.passAt1),
      pct(r.replyChecksPassed),
      one(r.turnsPerTicket),
      r.costPerTicketMicros === null ? "–" : formatMicros(r.costPerTicketMicros),
      ms(r.p50LatencyMs),
      String(r.errors + r.truncated),
    ]);
    failures.push([name, String(r.scored), ...FAILURE_GROUPS.map((g) => String(r.failed[g]))]);
    hand.push([
      name,
      String(r.tickets),
      `${r.needsAction} (${pct(r.tickets ? r.needsAction / r.tickets : null)})`,
      one(r.byHandScreens),
      one(r.byHandLookups),
      one(r.toolCallsPerTicket),
    ]);
  };
  for (const c of TICKET_CATEGORIES) {
    const r = summary.categories[c];
    if (r) add(c, r);
  }
  add("overall", o);

  const lines = [
    head,
    "",
    table(results),
    "",
    `reply checks: ${pct(o.replyChecksPassed)} of drafts passed every reply check (${pct(o.replyCheckRate)} of all reply checks). ` +
      "A simulator has no person editing drafts, so this stands in for the share sent unedited.",
    "",
    "Failures by what failed (attempts with at least one failed check of that kind):",
    table(failures),
    "",
    table(hand),
    "",
    summary.byHandNote,
    ...failureLines(report),
  ];
  return lines.join("\n");
}
