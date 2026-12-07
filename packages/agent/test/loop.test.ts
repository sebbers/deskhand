/** runAgent end to end with the fake provider, the test catalog and real Postgres. */
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPendingAction, listPendingActions } from "../src/actions.js";
import { dailySpendBudget } from "../src/budget.js";
import { createRun, getRun, listRunEvents, traceSink } from "../src/db.js";
import { runAgent, type ApprovalAnswer, type ApprovalRequest, type RunAgentOptions } from "../src/loop.js";
import { SYSTEM_PROMPT } from "../src/prompt.js";
import { fakeProvider, lastToolResult, type FakeTurn } from "../src/providers/fake.js";
import type { Block, Message, RunEvent } from "../src/types.js";
import { createStore, memoryCatalog, NOW } from "./helpers.js";

let t: TestDb;
let storeId: string;
let cat: ReturnType<typeof memoryCatalog>;

beforeAll(async () => {
  t = await createTestDb();
  storeId = await createStore(t.db);
});
afterAll(async () => t?.drop());
beforeEach(() => {
  cat = memoryCatalog();
});

async function run(script: FakeTurn[], extra: Partial<RunAgentOptions> & { approveWith?: ApprovalAnswer } = {}) {
  const provider = fakeProvider(script);
  const runId = await createRun(t.db, { storeId, source: "chat", provider: provider.name, model: provider.model });
  const events: RunEvent[] = [];
  const sink = traceSink(t.db, runId, (e) => events.push(e));
  const approvals: ApprovalRequest[] = [];
  const result = await runAgent({
    provider,
    tools: cat.tools,
    db: t.db,
    storeId,
    runId,
    now: NOW,
    messages: [],
    userMessage: "help",
    approve: async (req) => {
      approvals.push(req);
      return extra.approveWith ?? "approved";
    },
    emit: sink.emit,
    ...extra,
  });
  await sink.flush();
  return { result, provider, runId, events, approvals };
}

const types = (events: RunEvent[]) => events.filter((e) => e.type !== "text_delta").map((e) => e.type);
const resultsOf = (m: Message | undefined) =>
  (m?.blocks ?? []).filter((b): b is Extract<Block, { type: "tool_result" }> => b.type === "tool_result");
const parse = (s: string | undefined) => JSON.parse(s ?? "null") as Record<string, unknown>;

describe("runAgent", () => {
  it("read tool -> answer, with the system prompt, date line and specs sent", async () => {
    const { result, provider, events } = await run([
      { text: "Let me look.", toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] },
      (req) => ({ text: `Order total: ${parse(lastToolResult(req)?.content).totalCents}` }),
    ]);
    expect(result).toMatchObject({ status: "finished", turns: 2, costMicros: 280 });
    expect(result.reason).toBeUndefined();
    expect(result.usage).toEqual({ inputTokens: 200, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 });

    const req = provider.requests[0]!;
    expect(req.system).toBe(SYSTEM_PROMPT);
    expect(req.tools.map((s) => s.name)).toEqual(["get_order", "add_note", "refund_order", "boom"]);
    expect(req.messages[0]!.blocks).toEqual([
      { type: "text", text: "[Today's date: 2026-11-20]" },
      { type: "text", text: "help" },
    ]);
    const toolResult = parse(resultsOf(result.messages[2])[0]?.content);
    expect(toolResult).toMatchObject({ totalCents: 2400, note: { untrusted_customer_text: expect.any(String) } });
    expect(result.messages.at(-1)!.blocks).toEqual([{ type: "text", text: "Order total: 2400" }]);
    expect(types(events)).toEqual([
      "run_started",
      "assistant_text",
      "turn_finished",
      "tool_started",
      "tool_finished",
      "assistant_text",
      "turn_finished",
      "run_finished",
    ]);
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("Let me look.Order total: 2400");
  });

  it("invalid input -> error result with zod issues, tool not run, model corrects (D5)", async () => {
    const { result, events } = await run([
      { toolCalls: [{ name: "add_note", input: { orderNumber: "1042", body: "" } }] },
      (req) => {
        const r = lastToolResult(req)!;
        expect(r.isError).toBe(true);
        const err = parse(r.content).error as { code: string; issues: { path: string }[] };
        expect(err.code).toBe("invalid_input");
        expect(err.issues.map((i) => i.path).sort()).toEqual(["body", "orderNumber"]);
        return { toolCalls: [{ name: "add_note", input: { orderNumber: 1042, body: "Called customer" } }] };
      },
      { text: "Noted." },
    ]);
    expect(result.status).toBe("finished");
    expect(cat.executions.note).toBe(1);
    expect(cat.notes[0]!.key).toBe(`${result.runId}:call_2_1`); // D3 key = runId:callId
    const finished = events.filter((e) => e.type === "tool_finished");
    expect(finished.map((e) => e.ok)).toEqual([false, true]);
  });

  it("unknown tool and store errors come back as error results", async () => {
    const { result } = await run([
      {
        toolCalls: [
          { name: "nope", input: {} },
          { name: "get_order", input: { orderNumber: 9999 } },
        ],
      },
      (req) => {
        const results = resultsOf(req.messages.at(-1));
        expect(results.map((r) => parse(r.content).error)).toEqual([
          expect.objectContaining({ code: "unknown_tool" }),
          expect.objectContaining({ code: "not_found", message: "order 9999 not found" }),
        ]);
        return { text: "Not found." };
      },
    ]);
    expect(result.status).toBe("finished");
  });

  it("guarded approved -> pending action, executed once with the stored input, result to the model (D4)", async () => {
    const { result, approvals, events, runId } = await run([
      { toolCalls: [{ name: "refund_order", input: { orderNumber: 1042, amountCents: 2400, reason: null } }] },
      (req) => {
        const r = parse(lastToolResult(req)?.content);
        expect(r).toEqual({ status: "executed", result: { refundedCents: 2400, orderNumber: 1042 } });
        return { text: "Refunded $24.00." };
      },
    ]);
    expect(result.status).toBe("finished");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      runId,
      tool: "refund_order",
      input: { orderNumber: 1042, amountCents: 2400, reason: null },
      preview: { summary: "Refund 2400 cents to Ada Park (order 1042)" },
    });
    expect(cat.executions.refund).toBe(1);
    const action = await getPendingAction(t.db, storeId, approvals[0]!.actionId);
    expect(action).toMatchObject({ status: "executed", runId, source: "chat", decidedBy: "staff" });
    expect(cat.refunds[0]!.key).toBe(action!.id);
    expect(types(events)).toContain("approval_requested");
    expect(events.find((e) => e.type === "approval_resolved")).toMatchObject({ decision: "approved", ok: true });
  });

  it("time spent waiting for a person is reported apart from the tool's and the run's working time", async () => {
    const { events } = await run(
      [
        { toolCalls: [{ id: "look", name: "get_order", input: { orderNumber: 1042 } }] },
        {
          toolCalls: [
            { id: "refund", name: "refund_order", input: { orderNumber: 1042, amountCents: 100, reason: "x" } },
          ],
        },
        { text: "Done." },
      ],
      {
        approve: async () => {
          await new Promise((r) => setTimeout(r, 300)); // the approver reading the card
          return "approved";
        },
      },
    );
    const finishedTool = (id: string) =>
      events.find(
        (e): e is Extract<RunEvent, { type: "tool_finished" }> => e.type === "tool_finished" && e.callId === id,
      )!;
    const guarded = finishedTool("refund");
    expect(guarded.waitMs).toBeGreaterThanOrEqual(290);
    // The tool's own time (preview, store, execute) does not include the 300 ms wait.
    expect(guarded.durationMs).toBeLessThan(250);
    // A read tool never waits, and says nothing about waiting.
    expect(finishedTool("look")).not.toHaveProperty("waitMs");
    const end = events.find((e): e is Extract<RunEvent, { type: "run_finished" }> => e.type === "run_finished")!;
    expect(end.approvalWaitMs).toBe(guarded.waitMs);
    // A run with no approval has no wait to report.
    const plain = await run([{ text: "Hello." }]);
    expect(plain.events.find((e) => e.type === "run_finished")).not.toHaveProperty("approvalWaitMs");
  });

  it("guarded declined -> nothing runs and the model is told", async () => {
    const { result, approvals } = await run(
      [
        { toolCalls: [{ name: "refund_order", input: { orderNumber: 1042, amountCents: 100, reason: "x" } }] },
        (req) => {
          expect(parse(lastToolResult(req)?.content)).toMatchObject({ status: "declined" });
          return { text: "OK, not refunded." };
        },
      ],
      { approveWith: { decision: "declined", decidedBy: "staff:sam" } },
    );
    expect(result.status).toBe("finished");
    expect(cat.executions.refund).toBe(0);
    expect(await getPendingAction(t.db, storeId, approvals[0]!.actionId)).toMatchObject({
      status: "declined",
      decidedBy: "staff:sam",
    });
  });

  it("a preview error goes back to the model and creates no pending action", async () => {
    const before = (await listPendingActions(t.db, storeId)).length;
    const { result, approvals } = await run([
      { toolCalls: [{ name: "refund_order", input: { orderNumber: 1042, amountCents: 999_999, reason: null } }] },
      (req) => {
        expect(parse(lastToolResult(req)?.content).error).toMatchObject({ code: "invalid" });
        return { text: "Can't refund that much." };
      },
    ]);
    expect(result.status).toBe("finished");
    expect(approvals).toHaveLength(0);
    expect(await listPendingActions(t.db, storeId)).toHaveLength(before);
  });

  it("an action decided elsewhere (API) is reported as it ended up, not executed twice", async () => {
    const { decideAction } = await import("../src/actions.js");
    const { result } = await run(
      [
        { toolCalls: [{ name: "refund_order", input: { orderNumber: 1043, amountCents: 100, reason: null } }] },
        (req) => {
          expect(parse(lastToolResult(req)?.content)).toMatchObject({ status: "executed" });
          return { text: "Done." };
        },
      ],
      {
        approve: async (req) => {
          await decideAction(t.db, {
            storeId,
            actionId: req.actionId,
            decision: "approved",
            decidedBy: "api",
            tools: cat.tools,
            now: NOW,
          });
          return "approved";
        },
      },
    );
    expect(result.status).toBe("finished");
    expect(cat.executions.refund).toBe(1);
  });

  it("parallel tool calls -> one user message with all results in call order", async () => {
    const { result } = await run([
      {
        toolCalls: [
          { name: "get_order", input: { orderNumber: 1042 } },
          { name: "refund_order", input: { orderNumber: 1043, amountCents: 50, reason: null } },
          { name: "get_order", input: { orderNumber: 1043 } },
        ],
      },
      { text: "Done." },
    ]);
    expect(result.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const results = resultsOf(result.messages[2]);
    expect(results.map((r) => r.id)).toEqual(["call_1_1", "call_1_2", "call_1_3"]);
    expect(result.messages[2]!.blocks).toHaveLength(3);
    expect(parse(results[2]!.content)).toMatchObject({ refundedCents: 50 }); // ran after the approved refund
  });

  it("refusal stops without running any tool of that turn", async () => {
    const { result, events } = await run([
      {
        text: "I can't help with that.",
        toolCalls: [{ name: "add_note", input: { orderNumber: 1042, body: "x" } }],
        stopReason: "refusal",
      },
    ]);
    expect(result).toMatchObject({ status: "stopped", reason: "refusal", turns: 1 });
    expect(result.notice).toMatch(/declined/);
    expect(cat.executions.note).toBe(0);
    expect(types(events)).not.toContain("tool_started");
    // The conversation stays valid: the unrun call is answered.
    expect(parse(resultsOf(result.messages.at(-1))[0]?.content).error).toMatchObject({ code: "not_run" });
    expect(events.at(-1)).toMatchObject({ type: "run_finished", status: "stopped", reason: "refusal" });
  });

  it("max_tokens with tool calls doesn't run the truncated calls", async () => {
    const { result } = await run([
      {
        toolCalls: [{ name: "refund_order", input: { orderNumber: 1042, amountCents: 2400, reason: null } }],
        stopReason: "max_tokens",
      },
    ]);
    expect(result).toMatchObject({ status: "stopped", reason: "max_tokens" });
    expect(await listPendingActions(t.db, storeId, { runId: result.runId })).toEqual([]);
  });

  it("stops at the turn limit with a clear notice (D9)", async () => {
    const loop: FakeTurn = { toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] };
    const { result, provider } = await run([loop, loop, loop, loop], { limits: { maxTurns: 3 } });
    expect(result).toMatchObject({ status: "stopped", reason: "max_turns", turns: 3 });
    expect(result.notice).toMatch(/limit/);
    expect(provider.remaining()).toBe(1);
    expect(result.messages.at(-1)!.role).toBe("user"); // last results are in, conversation can continue
  });

  it("spend cap is checked before every model call (D9)", async () => {
    let calls = 0;
    const { result, provider } = await run(
      [{ toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] }, { text: "never" }],
      { budget: { check: () => (++calls <= 1 ? { allowed: true } : { allowed: false }) } },
    );
    expect(result).toMatchObject({ status: "stopped", reason: "spend_cap", turns: 1 });
    expect(provider.remaining()).toBe(1);
    expect(calls).toBe(2);
  });

  it("dailySpendBudget counts today's runs", async () => {
    const first = await run([{ text: "hi" }]);
    expect(first.result.costMicros).toBe(140);
    const spent = (await getRun(t.db, storeId, first.runId))!.costMicros;
    expect(spent).toBe(140);
    const { result } = await run([{ text: "hi" }], { budget: dailySpendBudget(t.db, { capMicros: 100 }) });
    expect(result).toMatchObject({ status: "stopped", reason: "spend_cap", turns: 0 });
  });

  it("abort while waiting for approval stops the run and declines the action", async () => {
    const ac = new AbortController();
    const approvals: ApprovalRequest[] = [];
    const { result, events } = await run(
      [{ toolCalls: [{ name: "refund_order", input: { orderNumber: 1042, amountCents: 100, reason: null } }] }],
      {
        signal: ac.signal,
        approve: (req) => {
          approvals.push(req);
          setTimeout(() => ac.abort(), 120);
          return new Promise(() => {});
        },
      },
    );
    expect(result).toMatchObject({ status: "stopped", reason: "aborted" });
    // The trace closes the approval (its card must stop asking) and counts the wait as the approver's.
    expect(events.find((e) => e.type === "approval_resolved")).toMatchObject({
      actionId: approvals[0]!.actionId,
      decision: "declined",
      // Nobody declined it: the run was stopped. The card words it from this.
      reason: "run_stopped",
    });
    const end = events.find((e): e is Extract<RunEvent, { type: "run_finished" }> => e.type === "run_finished")!;
    expect(end.approvalWaitMs).toBeGreaterThanOrEqual(100);
    expect(await getPendingAction(t.db, storeId, approvals[0]!.actionId)).toMatchObject({ status: "declined" });
    expect(cat.executions.refund).toBe(0);
    expect(parse(resultsOf(result.messages.at(-1))[0]?.content).error).toMatchObject({ code: "not_run" });
  });

  it("abort before a model call stops without calling it", async () => {
    const ac = new AbortController();
    ac.abort();
    const { result, provider } = await run([{ text: "x" }], { signal: ac.signal });
    expect(result).toMatchObject({ status: "stopped", reason: "aborted", turns: 0 });
    expect(provider.requests).toHaveLength(0);
  });

  it("an unexpected tool error fails the run", async () => {
    const { result, runId } = await run([{ toolCalls: [{ name: "boom", input: {} }] }]);
    expect(result).toMatchObject({ status: "failed", reason: "internal_error" });
    expect(result.error).toBeInstanceOf(TypeError);
    expect(await getRun(t.db, storeId, runId)).toMatchObject({ status: "failed", error: "internal_error" });
  });

  it("an unpriced model fails at run start without a model call", async () => {
    const provider = fakeProvider([{ text: "x" }], { model: "mystery" });
    const runId = await createRun(t.db, { storeId, source: "chat", provider: "fake", model: "mystery" });
    const result = await runAgent({
      provider,
      tools: cat.tools,
      db: t.db,
      storeId,
      runId,
      now: NOW,
      messages: [],
      userMessage: "hi",
      approve: async () => "declined",
    });
    expect(result).toMatchObject({ status: "failed", reason: "unpriced_model" });
    expect(provider.requests).toHaveLength(0);
  });

  it("persists events with increasing seq and run totals that match the turns (D8)", async () => {
    const { result, runId } = await run([
      { toolCalls: [{ name: "refund_order", input: { orderNumber: 1042, amountCents: 100, reason: null } }] },
      { toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }], usage: { outputTokens: 50 } },
      { text: "Done." },
    ]);
    const stored = await listRunEvents(t.db, { storeId, runId });
    expect(stored.map((e) => e.seq)).toEqual(stored.map((_, i) => i + 1));
    expect(stored.some((e) => e.type === "text_delta")).toBe(false);
    expect(stored.map((e) => e.type)).toEqual([
      "run_started",
      "turn_finished",
      "tool_started",
      "approval_requested",
      "approval_resolved",
      "tool_finished",
      "turn_finished",
      "tool_started",
      "tool_finished",
      "assistant_text",
      "turn_finished",
      "run_finished",
    ]);
    const turnCosts = stored
      .filter((e) => e.type === "turn_finished")
      .map((e) => (e as { costMicros: number }).costMicros);
    expect(turnCosts).toEqual([140, 200, 140]);
    const row = await getRun(t.db, storeId, runId);
    expect(row).toMatchObject({
      status: "finished",
      turns: 3,
      costMicros: 480,
      usage: { inputTokens: 300, outputTokens: 90, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    expect(result.costMicros).toBe(480);
  });

  it("continues a conversation with a second user message, echoing native content", async () => {
    const first = await run([
      { toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] },
      { text: "Order 1042 is $24.00." },
    ]);
    const { result, provider } = await run(
      [
        (req) => {
          expect(req.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
          expect(req.messages[1]!.native).toMatchObject({ provider: "fake", model: "fake" });
          return { text: "It was placed by Ada Park." };
        },
      ],
      { messages: first.result.messages, userMessage: "Who placed it?" },
    );
    expect(result.status).toBe("finished");
    expect(provider.requests[0]!.messages.at(-1)!.blocks.at(-1)).toEqual({ type: "text", text: "Who placed it?" });
    expect(result.messages).toHaveLength(6);
  });

  it("fails loudly when the loop asks for more turns than scripted", async () => {
    const { result } = await run([{ toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] }]);
    expect(result).toMatchObject({ status: "failed", reason: "internal_error" });
    expect((result.error as Error).name).toBe("FakeScriptExhausted");
  });
});
