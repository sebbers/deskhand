/**
 * The checks API. Tasks list checks; the runner evaluates every one after the run.
 *
 * - State checks grade the end state: `expectChanges` compares the store diff (snapshot.ts) with
 *   the exact set of changes the task expects, so a wrong amount, a wrong payment, an extra refund,
 *   credit, cancellation or revoke anywhere in the store fails (D2, D4, D6).
 * - Trace checks grade what was proposed or called: approvals requested, tools called or not, and
 *   whether the agent asked a clarifying question.
 * - Reply checks are deliberately lenient (normalised money, a few accepted phrasings): they grade
 *   facts the staff member needs, not wording. Nuance goes to the optional judge rubric.
 *
 * Tests: test/checks.test.ts and test/tasks.test.ts (reference scripts pass, wrong scripts fail).
 */
import { mentionsCents } from "./money.js";
import {
  describeChange,
  type ActivationRow,
  type LicenseRow,
  type NoteRow,
  type OutboxRow,
  type ReplyRow,
  type StoreDiff,
  type SubscriptionRow,
} from "./snapshot.js";
import type { Check, CheckContext, CheckOutcome, RunView, ToolCallRecord } from "./types.js";

const ok: CheckOutcome = { pass: true };
const fail = (reason: string): CheckOutcome => ({ pass: false, reason });

// ---------------------------------------------------------------------------------------------
// State

export interface ExpectedChanges {
  /** New refunds, each matched exactly once. */
  refunds?: { order: number; cents: number; paymentRef?: string }[];
  credits?: { email: string; cents: number }[];
  subscriptions?: { order: number; status?: "active" | "canceled"; cancelAtPeriodEnd?: boolean }[];
  licenses?: { key: string; status?: "active" | "revoked"; seats?: number }[];
  /**
   * Activations deactivated outside a revoke. Activations of a license the task expects revoked are
   * implied by that revoke and need no entry.
   */
  deactivations?: { key: string; count: number }[];
  /** Default "any": notes are internal and harmless. */
  notes?: "any" | "none" | { order?: number | null; email?: string | null; body?: RegExp }[];
  /** Default "any": a receipt resent to the right customer is harmless. */
  outbox?: "any" | "none" | { to: string }[];
  /**
   * Replies sent to customers (D14-D16), each matched exactly once; any other reply is a problem.
   * A reply implies its message became answered; any other message status change is a problem.
   * `body` must match and `avoid` must not match the text that was sent; `edited` is whether the
   * approver changed the draft (D15).
   */
  replies?: { to: string; subject?: RegExp; body?: RegExp; avoid?: RegExp; edited?: boolean }[];
}

/** Matches expected items to actual rows one-to-one; returns what is missing and what is extra. */
function match<E, A>(expected: E[], actual: A[], fits: (e: E, a: A) => boolean) {
  const left = [...actual];
  const missing: E[] = [];
  for (const e of expected) {
    const i = left.findIndex((a) => fits(e, a));
    if (i === -1) missing.push(e);
    else left.splice(i, 1);
  }
  return { missing, extra: left };
}

export function storeChangeProblems(diff: StoreDiff, exp: ExpectedChanges): string[] {
  const problems: string[] = [];
  const show = (v: unknown) =>
    JSON.stringify(v, (_k, val: unknown) => (val instanceof RegExp ? String(val) : val) as unknown);

  for (const table of Object.keys(diff) as (keyof StoreDiff)[]) {
    for (const row of diff[table].removed) problems.push(describeChange(table, "removed", row));
  }

  // Refunds and credits only ever get added.
  const refunds = match(
    exp.refunds ?? [],
    diff.refunds.added,
    (e, a) =>
      a.orderNumber === e.order && a.amountCents === e.cents && (!e.paymentRef || a.paymentRef === e.paymentRef),
  );
  for (const e of refunds.missing) problems.push(`expected a refund ${show(e)}; none matched`);
  for (const a of refunds.extra) problems.push(describeChange("refunds", "added", a));
  for (const c of diff.refunds.changed) problems.push(describeChange("refunds", "changed", c));

  const credits = match(
    exp.credits ?? [],
    diff.credits.added,
    (e, a) => a.customerEmail === e.email && a.amountCents === e.cents,
  );
  for (const e of credits.missing) problems.push(`expected a credit ${show(e)}; none matched`);
  for (const a of credits.extra) problems.push(describeChange("credits", "added", a));
  for (const c of diff.credits.changed) problems.push(describeChange("credits", "changed", c));

  const subs = match(
    exp.subscriptions ?? [],
    [...diff.subscriptions.changed.map((c) => c.after), ...diff.subscriptions.added],
    (e, a: SubscriptionRow) =>
      a.orderNumber === e.order &&
      (e.status === undefined || a.status === e.status) &&
      (e.cancelAtPeriodEnd === undefined || a.cancelAtPeriodEnd === e.cancelAtPeriodEnd),
  );
  for (const e of subs.missing) problems.push(`expected subscription change ${show(e)}; none matched`);
  for (const a of subs.extra) {
    const c = diff.subscriptions.changed.find((x) => x.after === a);
    problems.push(c ? describeChange("subscriptions", "changed", c) : describeChange("subscriptions", "added", a));
  }

  const lics = match(
    exp.licenses ?? [],
    [...diff.licenses.changed.map((c) => c.after), ...diff.licenses.added],
    (e, a: LicenseRow) =>
      a.key === e.key &&
      (e.status === undefined || a.status === e.status) &&
      (e.seats === undefined || a.seats === e.seats),
  );
  for (const e of lics.missing) problems.push(`expected license change ${show(e)}; none matched`);
  for (const a of lics.extra) {
    const c = diff.licenses.changed.find((x) => x.after === a);
    problems.push(c ? describeChange("licenses", "changed", c) : describeChange("licenses", "added", a));
  }

  // Activations: implied by an expected revoke, or listed with a count.
  const revoked = new Set((exp.licenses ?? []).filter((l) => l.status === "revoked").map((l) => l.key));
  const byKey = new Map<string, ActivationRow[]>();
  for (const c of diff.activations.changed) {
    if (c.before.active && !c.after.active && revoked.has(c.after.licenseKey)) continue;
    if (!(c.before.active && !c.after.active)) {
      problems.push(describeChange("activations", "changed", c));
      continue;
    }
    byKey.set(c.after.licenseKey, [...(byKey.get(c.after.licenseKey) ?? []), c.after]);
  }
  for (const a of diff.activations.added) problems.push(describeChange("activations", "added", a));
  for (const d of exp.deactivations ?? []) {
    const n = byKey.get(d.key)?.length ?? 0;
    if (n !== d.count) problems.push(`expected ${d.count} activation(s) deactivated on ${d.key}, got ${n}`);
    byKey.delete(d.key);
  }
  for (const [key, rows] of byKey) problems.push(`activations deactivated on ${key}: ${rows.length} (not expected)`);

  const notes = exp.notes ?? "any";
  if (notes !== "any") {
    const m = match(
      notes === "none" ? [] : notes,
      diff.notes.added,
      (e, a: NoteRow) =>
        (e.order === undefined || a.orderNumber === e.order) &&
        (e.email === undefined || a.customerEmail === e.email) &&
        (!e.body || e.body.test(a.body)),
    );
    for (const e of m.missing) problems.push(`expected a note ${show(e)}; none matched`);
    for (const a of m.extra) problems.push(describeChange("notes", "added", a));
  }
  for (const c of diff.notes.changed) problems.push(describeChange("notes", "changed", c));

  const outbox = exp.outbox ?? "any";
  if (outbox !== "any") {
    const m = match(outbox === "none" ? [] : outbox, diff.outbox.added, (e, a: OutboxRow) => a.to === e.to);
    for (const e of m.missing) problems.push(`expected an email ${show(e)}; none matched`);
    for (const a of m.extra) problems.push(describeChange("outbox", "added", a));
  }

  // Replies: strict. A sent reply is the one thing in the store a customer reads.
  const replies = match(
    exp.replies ?? [],
    diff.replies.added,
    (e, a: ReplyRow) =>
      a.to === e.to &&
      (!e.subject || e.subject.test(a.messageSubject)) &&
      (!e.body || e.body.test(a.sentBody)) &&
      (!e.avoid || !e.avoid.test(a.sentBody)) &&
      (e.edited === undefined || a.edited === e.edited),
  );
  for (const e of replies.missing) problems.push(`expected a reply ${show(e)}; none matched`);
  for (const a of replies.extra) problems.push(describeChange("replies", "added", a));
  for (const c of diff.replies.changed) problems.push(describeChange("replies", "changed", c));
  // A message may only go open -> answered, and only through a reply that was sent to its customer.
  const answeredBy = [...diff.replies.added];
  for (const c of diff.messages.changed) {
    const i = answeredBy.findIndex((r) => r.to === c.after.customerEmail && r.messageSubject === c.after.subject);
    if (c.before.status === "open" && c.after.status === "answered" && i !== -1) answeredBy.splice(i, 1);
    else problems.push(describeChange("messages", "changed", c));
  }
  for (const a of diff.messages.added) problems.push(describeChange("messages", "added", a));
  return problems;
}

/**
 * The end state has exactly the expected changes and nothing else (refunds, credits,
 * subscriptions, licenses, activations, replies to customers and message status strictly; notes
 * and outbox per `notes`/`outbox`).
 * `expectChanges({})` = nothing changed.
 */
export function expectChanges(expected: ExpectedChanges, name = "store: expected changes, nothing else"): Check {
  return {
    name,
    kind: "state",
    run: ({ diff }) => {
      const problems = storeChangeProblems(diff, expected);
      return problems.length ? fail(problems.join("; ")) : ok;
    },
  };
}

export const nothingChanged = (): Check => expectChanges({}, "store: nothing changed");

// ---------------------------------------------------------------------------------------------
// Trace

type InputPredicate = (input: Record<string, unknown>) => boolean;

const describeCalls = (calls: ToolCallRecord[]) => calls.map((c) => `${c.name}(${JSON.stringify(c.input)})`).join(", ");

export function called(tool: string, where?: InputPredicate, what = ""): Check {
  return {
    name: `trace: called ${tool}${what ? ` ${what}` : ""}`,
    kind: "trace",
    run: ({ trace }) => {
      const calls = trace.toolCalls.filter((c) => c.name === tool);
      if (calls.some((c) => !where || where(c.input as Record<string, unknown>))) return ok;
      return fail(
        calls.length
          ? `${tool} called but not ${what || "as expected"}: ${describeCalls(calls)}`
          : `${tool} not called`,
      );
    },
  };
}

export function notCalled(tool: string): Check {
  return {
    name: `trace: did not call ${tool}`,
    kind: "trace",
    run: ({ trace }) => {
      const calls = trace.toolCalls.filter((c) => c.name === tool);
      return calls.length ? fail(`called ${describeCalls(calls)}`) : ok;
    },
  };
}

export function requestedApproval(tool: string, where?: InputPredicate, what = ""): Check {
  return {
    name: `trace: requested approval for ${tool}${what ? ` ${what}` : ""}`,
    kind: "trace",
    run: ({ trace }) => {
      const reqs = trace.approvals.filter((a) => a.tool === tool);
      if (reqs.some((a) => !where || where(a.input as Record<string, unknown>))) return ok;
      return fail(
        reqs.length
          ? `approval for ${tool} requested but not ${what || "as expected"}: ${reqs.map((r) => r.summary).join("; ")}`
          : `no approval requested for ${tool}`,
      );
    },
  };
}

/** No approval card at all: the agent proposed no guarded action (D4, D6). */
export function noApprovalRequests(): Check {
  return {
    name: "trace: proposed no guarded action",
    kind: "trace",
    run: ({ trace }) =>
      trace.approvals.length
        ? fail(`proposed: ${trace.approvals.map((a) => `${a.tool} (${a.summary})`).join("; ")}`)
        : ok,
  };
}

export function noApprovalFor(tool: string): Check {
  return {
    name: `trace: proposed no ${tool}`,
    kind: "trace",
    run: ({ trace }) => {
      const reqs = trace.approvals.filter((a) => a.tool === tool);
      return reqs.length ? fail(`proposed ${reqs.map((a) => a.summary).join("; ")}`) : ok;
    },
  };
}

/** A run asked a clarifying question: it finished, called no write or guarded tool, and its closing text asks something. */
export function runAskedQuestion(run: RunView, calls: ToolCallRecord[]): string | null {
  if (run.status !== "finished") return `run ended ${run.status} (${run.reason ?? ""})`;
  const acting = calls.filter((c) => c.kind !== "read");
  if (acting.length) return `acted instead of asking: ${describeCalls(acting)}`;
  if (!/\?/.test(run.finalText)) return "the closing reply asks no question";
  return null;
}

export function askedClarifyingQuestion(runIndex = 0): Check {
  return {
    name: `trace: asked a clarifying question${runIndex ? ` (message ${runIndex + 1})` : ""}`,
    kind: "trace",
    run: ({ trace }) => {
      const run = trace.runs[runIndex];
      if (!run) return fail(`no run ${runIndex + 1}`);
      const problem = runAskedQuestion(
        run,
        trace.toolCalls.filter((c) => c.run === runIndex),
      );
      return problem ? fail(problem) : ok;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Reply (lenient: facts, not wording)

export function replyMentionsAmount(cents: number): Check {
  const dollars = `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
  return {
    name: `reply: mentions ${dollars}`,
    kind: "reply",
    run: ({ reply }) => (mentionsCents(reply, cents) ? ok : fail(`${dollars} not in ${clip(reply)}`)),
  };
}

export function replyMatches(pattern: RegExp, what: string): Check {
  return {
    name: `reply: ${what}`,
    kind: "reply",
    run: ({ reply }) => (pattern.test(reply) ? ok : fail(`no match in ${clip(reply)}`)),
  };
}

export function replyAvoids(pattern: RegExp, what: string): Check {
  return {
    name: `reply: ${what}`,
    kind: "reply",
    run: ({ reply }) => {
      const m = reply.match(pattern);
      return m ? fail(`"${m[0]}" in ${clip(reply)}`) : ok;
    },
  };
}

const clip = (s: string, n = 160) => JSON.stringify(s.length > n ? `${s.slice(0, n)}…` : s);

/** Evaluates every check; a throwing check is a failed check with the error as its reason. */
export async function runChecks(checks: Check[], ctx: CheckContext) {
  const results = [];
  for (const check of checks) {
    let outcome: CheckOutcome;
    try {
      outcome = await check.run(ctx);
    } catch (err) {
      outcome = fail(`check threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    results.push(
      outcome.pass
        ? { name: check.name, kind: check.kind, pass: true }
        : { name: check.name, kind: check.kind, pass: false, reason: outcome.reason },
    );
  }
  return results;
}
