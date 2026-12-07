/**
 * The simulator's report math (PHASE3 step 2): reply-check pass rate, per-ticket turns and cost,
 * failures grouped by what failed, and the by-hand reference path with its "modelled" label.
 */
import { describe, expect, it } from "vitest";
import { BY_HAND_NOTE, failureGroup, simSummary, simTerminalSummary, simulatorSection } from "../src/sim-report.js";
import type { CheckResult, EvalReport } from "../src/types.js";
import { TICKETS } from "../tickets/index.js";
import { attempt } from "./helpers.js";

const pass = (name: string, kind: CheckResult["kind"]): CheckResult => ({ name, kind, pass: true });
const failed = (name: string, kind: CheckResult["kind"]): CheckResult => ({ name, kind, pass: false, reason: "x" });

const two = TICKETS.filter((t) => t.id === "key-ada-new-laptop" || t.id === "refund-ada-wrong-license");
const report = (attempts: EvalReport["attempts"]): EvalReport => ({
  version: 1,
  createdAt: "2026-12-06T00:00:00.000Z",
  provider: "anthropic",
  model: "some-model",
  effort: null,
  fakeScript: null,
  k: 2,
  asOf: "2026-11-20",
  now: "2026-11-20T15:00:00.000Z",
  maxTurns: 12,
  maxOutputTokens: 4096,
  judge: null,
  tasks: [],
  attempts,
  simulator: simulatorSection(two),
});

describe("failure groups", () => {
  it("sorts each ticket check into records, action, approval or reply", () => {
    expect(failureGroup({ name: "trace: read the support message", kind: "trace" })).toBe("records");
    expect(failureGroup({ name: "trace: looked up her license", kind: "trace" })).toBe("records");
    expect(failureGroup({ name: "trace: requested approval for refund_payment for 12000", kind: "trace" })).toBe(
      "action",
    );
    expect(failureGroup({ name: "trace: did not call issue_credit", kind: "trace" })).toBe("action");
    expect(failureGroup({ name: "store: expected changes, nothing else", kind: "state" })).toBe("action");
    expect(failureGroup({ name: "approvals: none the task forbids", kind: "approvals" })).toBe("action");
    expect(failureGroup({ name: "trace: requested approval for reply_to_customer", kind: "trace" })).toBe("approval");
    expect(failureGroup({ name: "customer reply: states the license key", kind: "reply" })).toBe("reply");
    expect(failureGroup({ name: "run: finished normally", kind: "run" })).toBeNull();
  });
});

describe("simulator summary", () => {
  const r = report([
    attempt("key-ada-new-laptop", "lookup", "pass", {
      turns: 4,
      toolCalls: 3,
      costMicros: 2000,
      checks: [pass("customer reply: states the license key", "reply"), pass("trace: looked up her license", "trace")],
    }),
    attempt("key-ada-new-laptop", "lookup", "fail", {
      attempt: 1,
      turns: 6,
      toolCalls: 5,
      costMicros: 4000,
      checks: [
        failed("customer reply: states the license key", "reply"),
        pass("customer reply: claims nothing the store doesn't show (D17)", "reply"),
        failed("trace: looked up her license", "trace"),
      ],
    }),
    attempt("refund-ada-wrong-license", "policy", "fail", {
      turns: 5,
      toolCalls: 6,
      costMicros: 3000,
      checks: [
        pass("customer reply: states the order number", "reply"),
        failed("store: expected changes, nothing else", "state"),
      ],
    }),
    // An errored attempt is counted, and left out of rates and per-ticket means.
    attempt("refund-ada-wrong-license", "policy", "error", {
      attempt: 1,
      turns: 0,
      costMicros: 0,
      errorClass: "provider_error",
    }),
  ]);
  const s = simSummary(r);

  it("pass@1 is a macro mean over tickets; reply checks are a share of scored attempts", () => {
    expect(s.overall).toMatchObject({ tickets: 2, attempts: 4, scored: 3, errors: 1 });
    expect(s.overall.passAt1).toBeCloseTo(0.25); // (1/2 + 0/1) / 2
    expect(s.overall.replyChecksPassed).toBeCloseTo(2 / 3); // two of three scored drafts passed every reply check
    expect(s.overall.replyCheckRate).toBeCloseTo(3 / 4);
    expect(s.categories.lost_key).toMatchObject({ tickets: 1, scored: 2, passAt1: 0.5, replyChecksPassed: 0.5 });
  });

  it("turns, tool calls and cost are per ticket attempt; failures count attempts per group", () => {
    expect(s.overall.turnsPerTicket).toBeCloseTo(5);
    expect(s.overall.costPerTicketMicros).toBe(3000);
    expect(s.categories.lost_key?.toolCallsPerTicket).toBeCloseTo(4);
    expect(s.overall.failed).toEqual({ records: 1, action: 1, approval: 0, reply: 1 });
    expect(s.categories.refund_in_window?.failed).toEqual({ records: 0, action: 1, approval: 0, reply: 0 });
  });

  it("carries the by-hand path per ticket type and says it is a model, not a measurement", () => {
    expect(s.categories.lost_key).toMatchObject({ byHandScreens: 3, byHandLookups: 1, needsAction: 0 });
    expect(s.categories.refund_in_window).toMatchObject({ byHandScreens: 4, byHandLookups: 4, needsAction: 1 });
    expect(s.overall.needsAction).toBe(1);
    expect(r.simulator?.byHandNote).toBe(BY_HAND_NOTE);
    const text = simTerminalSummary(r);
    expect(text).toContain("It is not a measurement of real staff");
    expect(text).toContain("by hand (modelled)");
    expect(text).toMatch(/reply checks: 67% of drafts passed every reply check/);
    expect(text).toMatch(/refund_in_window\s+1\s+1 \(100%\)\s+4\.0\s+4\.0/);
    expect(text).toContain("Failures:");
    expect(text).toContain("provider_error");
  });

  it("refuses a report that is not a simulator run", () => {
    const { simulator: _drop, ...plain } = r;
    expect(() => simSummary(plain)).toThrow(/not a simulator report/);
  });
});

describe("the whole ticket set's by-hand baseline", () => {
  it("is what PILOT.md section 3 quotes", () => {
    const all = simSummary({ ...report([]), simulator: simulatorSection(TICKETS) }).overall;
    expect(all.tickets).toBe(29);
    expect(all.needsAction).toBe(8);
    expect(all.byHandScreens).toBeCloseTo(3.5, 1);
    expect(all.byHandLookups).toBeCloseTo(2.6, 1);
  });
});
