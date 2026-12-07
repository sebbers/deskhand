import { describe, expect, it } from "vitest";
import {
  chatReducer,
  initialChatState,
  lastSeqOf,
  type ChatAction,
  type ChatEntry,
  type ChatState,
  type IncomingEvent,
} from "../src/agent/runState";

const RUN = "run-1";
const usage = { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 };
const preview = {
  summary: "Refund $120.00 to Ada Park on order 1042 (visa •••• 4242)",
  details: { customer: "Ada Park", amountCents: 12000, withinRefundWindow: true, policyNotes: [] },
};

/** The stored events of a run that refunds order 1042 after approval (seq as the API stores them). */
const stored: IncomingEvent[] = [
  {
    seq: 1,
    at: "2026-12-01T10:00:00.000Z",
    type: "run_started",
    runId: RUN,
    provider: "fake",
    model: "fake-1",
    request: "Refund order 1042 but keep her license active",
  },
  {
    seq: 2,
    at: "2026-12-01T10:00:01.000Z",
    type: "tool_started",
    callId: "c1",
    name: "get_order",
    kind: "read",
    input: { order: 1042 },
  },
  {
    seq: 3,
    at: "2026-12-01T10:00:01.100Z",
    type: "tool_finished",
    callId: "c1",
    name: "get_order",
    ok: true,
    result: { number: 1042 },
    durationMs: 100,
  },
  { seq: 4, at: "2026-12-01T10:00:02.000Z", type: "assistant_text", turn: 1, text: "I'll refund the payment." },
  {
    seq: 5,
    at: "2026-12-01T10:00:02.000Z",
    type: "turn_finished",
    turn: 1,
    model: "fake-1",
    stopReason: "tool_use",
    usage,
    costMicros: 1500,
    latencyMs: 900,
  },
  {
    seq: 6,
    at: "2026-12-01T10:00:02.100Z",
    type: "tool_started",
    callId: "c2",
    name: "refund_payment",
    kind: "guarded",
    input: { amountCents: 12000 },
  },
  {
    seq: 7,
    at: "2026-12-01T10:00:02.200Z",
    type: "approval_requested",
    actionId: "act-1",
    callId: "c2",
    tool: "refund_payment",
    input: { amountCents: 12000 },
    preview,
  },
  {
    seq: 8,
    at: "2026-12-01T10:00:09.000Z",
    type: "approval_resolved",
    actionId: "act-1",
    decision: "approved",
    ok: true,
    result: { refundId: "r1" },
  },
  {
    seq: 9,
    at: "2026-12-01T10:00:09.050Z",
    type: "tool_finished",
    callId: "c2",
    name: "refund_payment",
    ok: true,
    result: { refundId: "r1" },
    durationMs: 150,
    waitMs: 6800,
  },
  {
    seq: 10,
    at: "2026-12-01T10:00:10.000Z",
    type: "assistant_text",
    turn: 2,
    text: "Done: refunded $120.00 and kept the license.",
  },
  {
    seq: 11,
    at: "2026-12-01T10:00:10.000Z",
    type: "turn_finished",
    turn: 2,
    model: "fake-1",
    stopReason: "end_turn",
    usage,
    costMicros: 1600,
    latencyMs: 800,
  },
  {
    seq: 12,
    at: "2026-12-01T10:00:10.500Z",
    type: "run_finished",
    status: "finished",
    turns: 2,
    usage,
    costMicros: 3100,
    approvalWaitMs: 6800,
  },
] as IncomingEvent[];

const ev = (event: IncomingEvent): ChatAction => ({ type: "event", runId: RUN, event, receivedAt: 0 });
const run = (state: ChatState, actions: ChatAction[]) => actions.reduce(chatReducer, state);
const kinds = (s: ChatState) => s.entries.map((e) => e.kind);
const byKind = <K extends ChatEntry["kind"]>(s: ChatState, k: K) =>
  s.entries.filter((e): e is Extract<ChatEntry, { kind: K }> => e.kind === k);

describe("chatReducer", () => {
  it("appends text deltas to one streaming bubble and settles it on assistant_text", () => {
    let s = run(initialChatState(), [
      ev(stored[0]!),
      ev({ type: "text_delta", text: "I'll " }),
      ev({ type: "text_delta", text: "refund" }),
    ]);
    const bubble = byKind(s, "assistant");
    expect(bubble).toHaveLength(1);
    expect(bubble[0]).toMatchObject({ text: "I'll refund", streaming: true });
    expect(s.announcement).toBeNull(); // not announced per token

    s = chatReducer(s, ev({ seq: 2, type: "assistant_text", turn: 1, text: "I'll refund the payment." }));
    expect(byKind(s, "assistant")).toEqual([
      expect.objectContaining({ text: "I'll refund the payment.", streaming: false, turn: 1 }),
    ]);
    expect(s.announcement?.text).toBe("I'll refund the payment."); // announced on turn end
  });

  it("builds tool steps, the approval card and the finish footer from a full run", () => {
    const s = run(initialChatState(), stored.map(ev));
    expect(kinds(s)).toEqual(["user", "tool", "assistant", "tool", "approval", "assistant", "finish"]);
    const [read, refund] = byKind(s, "tool");
    expect(read).toMatchObject({ name: "get_order", status: "ok", durationMs: 100, toolKind: "read" });
    expect(refund).toMatchObject({
      name: "refund_payment",
      status: "ok",
      toolKind: "guarded",
      result: { refundId: "r1" },
      // The tool's own time, and the approver's beside it.
      durationMs: 150,
      waitMs: 6800,
    });
    expect(read).not.toHaveProperty("waitMs");
    expect(byKind(s, "approval")[0]).toMatchObject({ actionId: "act-1", decision: "approved", ok: true });
    expect(byKind(s, "finish")[0]).toMatchObject({
      status: "finished",
      turns: 2,
      costMicros: 3100,
      model: "fake-1",
      elapsedMs: 10_500,
      approvalWaitMs: 6800,
    });
    // A readable title replaces the id-only request in the bubble; the request text is kept.
    const labelled = chatReducer(s, { type: "request_label", runId: RUN, label: "Draft a reply to Ada Park" });
    expect(byKind(labelled, "user")[0]).toMatchObject({
      text: "Refund order 1042 but keep her license active",
      display: "Draft a reply to Ada Park",
    });
    expect(byKind(s, "user")[0]!.text).toBe("Refund order 1042 but keep her license active");
    expect(s.activeRunId).toBeNull();
    expect(lastSeqOf(s, RUN)).toBe(12);
  });

  it("does not duplicate anything when events are replayed after a reconnect (dedupe by seq)", () => {
    // Live: first 7 events with deltas, then the stream drops.
    const live = run(initialChatState(), [
      ...stored.slice(0, 3).map(ev),
      ev({ type: "text_delta", text: "I'll refund" }),
      ...stored.slice(3, 7).map(ev),
    ]);
    expect(live.activeRunId).toBe(RUN);
    expect(byKind(live, "approval")[0]!.decision).toBe("pending");

    // Reconnect: the server replays from the start (worst case), then continues live.
    const resumed = run(live, stored.map(ev));
    const fresh = run(initialChatState(), stored.map(ev));
    expect(kinds(resumed)).toEqual(kinds(fresh));
    expect(byKind(resumed, "tool")).toHaveLength(2);
    expect(byKind(resumed, "approval")).toHaveLength(1);
    expect(byKind(resumed, "assistant").map((a) => a.text)).toEqual([
      "I'll refund the payment.",
      "Done: refunded $120.00 and kept the license.",
    ]);
    expect(byKind(resumed, "finish")).toHaveLength(1);
  });

  it("repairs a bubble whose deltas were lost while disconnected", () => {
    const s = run(initialChatState(), [
      ev(stored[0]!),
      ev({ type: "text_delta", text: "I'll re" }),
      // ...connection lost; the rest of the deltas never arrive...
      ev(stored[3]!),
    ]);
    expect(byKind(s, "assistant")).toEqual([expect.objectContaining({ text: "I'll refund the payment." })]);
  });

  it("a run that ends with an approval still open closes the card, and ends only once", () => {
    const open = stored.filter(
      (e) => !["approval_resolved", "tool_finished", "run_finished"].includes(e.type) || e.seq! < 7,
    );
    const end = { type: "run_finished", status: "failed", reason: "interrupted", turns: 1, usage, costMicros: 0 };
    const s = run(initialChatState(), [
      ...open.map(ev),
      ev({ ...end, seq: 20 } as IncomingEvent),
      ev({ ...end, seq: 21, status: "stopped", reason: "aborted" } as IncomingEvent),
    ]);
    // Closed by the run ending, not by a person and not by the approval window running out.
    expect(byKind(s, "approval")[0]).toMatchObject({ decision: "declined", reason: "run_interrupted" });
    const stoppedRun = run(initialChatState(), [
      ...open.map(ev),
      ev({ ...end, seq: 20, status: "stopped", reason: "aborted" } as IncomingEvent),
    ]);
    expect(byKind(stoppedRun, "approval")[0]).toMatchObject({ decision: "declined", reason: "run_stopped" });
    // The server's own event carries the reason through.
    const told = run(initialChatState(), [
      ...open.map(ev),
      ev({
        type: "approval_resolved",
        actionId: (byKind(s, "approval")[0] as { actionId: string }).actionId,
        decision: "declined",
        ok: true,
        reason: "run_stopped",
        seq: 19,
      } as IncomingEvent),
    ]);
    expect(byKind(told, "approval")[0]).toMatchObject({ decision: "declined", reason: "run_stopped" });
    expect(byKind(s, "finish")).toHaveLength(1);
    expect(byKind(s, "finish")[0]).toMatchObject({ reason: "interrupted" });
    expect(s.activeRunId).toBeNull();
  });

  it("ignores stray deltas after run_finished", () => {
    const s = run(initialChatState(), [...stored.map(ev), ev({ type: "text_delta", text: "late" })]);
    expect(byKind(s, "assistant")).toHaveLength(2);
  });

  it("links the optimistic user message to its run so run_started doesn't add a second one", () => {
    const s = run(initialChatState(), [
      { type: "user_message", localKey: "k1", text: "Refund order 1042 but keep her license active" },
      { type: "run_created", localKey: "k1", runId: RUN, conversationId: "conv-1" },
      ev(stored[0]!),
    ]);
    expect(byKind(s, "user")).toHaveLength(1);
    expect(s.conversationId).toBe("conv-1");
    expect(s.activeRunId).toBe(RUN);
    expect(s.starting).toBe(false);
  });

  it("records a local approval decision and lets approval_resolved settle the outcome", () => {
    let s = run(initialChatState(), stored.slice(0, 7).map(ev));
    s = chatReducer(s, { type: "approval_decided", actionId: "act-1", decision: "declined", ok: true });
    expect(byKind(s, "approval")[0]).toMatchObject({ decision: "declined" });
    s = chatReducer(s, ev({ seq: 8, type: "approval_resolved", actionId: "act-1", decision: "declined", ok: true }));
    expect(byKind(s, "approval")[0]).toMatchObject({ decision: "declined", ok: true });
  });

  it("announces approval requests and stop notices", () => {
    let s = run(initialChatState(), stored.slice(0, 7).map(ev));
    expect(s.announcement?.text).toMatch(/^Approval needed: Refund \$120\.00/);
    s = chatReducer(
      s,
      ev({ seq: 8, type: "run_finished", status: "stopped", reason: "max_turns", turns: 12, usage, costMicros: 9 }),
    );
    expect(byKind(s, "finish")[0]).toMatchObject({ status: "stopped", reason: "max_turns" });
    expect(s.announcement?.text).toMatch(/limit on steps/);
  });

  it("shows a run that couldn't start (429) as an error notice", () => {
    const s = run(initialChatState(), [
      { type: "user_message", localKey: "k", text: "hi" },
      { type: "run_not_started", localKey: "k", message: "Spending limit reached" },
    ]);
    expect(s.starting).toBe(false);
    expect(byKind(s, "notice")[0]).toMatchObject({ tone: "error", text: "Spending limit reached" });
  });
});
