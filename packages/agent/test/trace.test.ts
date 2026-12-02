/** Run traces (D8, D12): append-only events with increasing seq, run totals, store scoping. */
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendEvent, createRun, getRun, listRunEvents, traceSink } from "../src/db.js";
import type { RunEvent } from "../src/types.js";
import { createStore } from "./helpers.js";

let t: TestDb;
let storeId: string;
let otherStoreId: string;
beforeAll(async () => {
  t = await createTestDb();
  storeId = await createStore(t.db);
  otherStoreId = await createStore(t.db, "other");
});
afterAll(async () => t?.drop());

const newRun = () => createRun(t.db, { storeId, source: "chat", provider: "fake", model: "fake" });
const text = (turn: number): RunEvent => ({ type: "assistant_text", turn, text: `t${turn}` });

describe("appendEvent", () => {
  it("gives concurrent writers distinct, gap-free seqs and skips text_delta", async () => {
    const runId = await newRun();
    const seqs = await Promise.all(Array.from({ length: 25 }, (_, i) => appendEvent(t.db, runId, text(i))));
    expect([...seqs].sort((a, b) => a! - b!)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(await appendEvent(t.db, runId, { type: "text_delta", text: "x" })).toBeNull();
    const events = await listRunEvents(t.db, { storeId, runId, afterSeq: 20 });
    expect(events.map((e) => e.seq)).toEqual([21, 22, 23, 24, 25]);
    expect(typeof events[0]!.at).toBe("string");
  });

  it("is append-only and store-scoped", async () => {
    const runId = await newRun();
    await appendEvent(t.db, runId, text(1));
    await expect(t.db.deleteFrom("run_events").where("run_id", "=", runId).execute()).rejects.toThrow(/append-only/);
    expect(await listRunEvents(t.db, { storeId: otherStoreId, runId })).toEqual([]);
    expect(await getRun(t.db, otherStoreId, runId)).toBeNull();
  });

  it("masks anything shaped like an API key (D11)", async () => {
    const runId = await newRun();
    await appendEvent(t.db, runId, { type: "assistant_text", turn: 1, text: "key sk-ant-api03-abcdefghijklmnop here" });
    const [e] = await listRunEvents(t.db, { storeId, runId });
    expect(e).toMatchObject({ text: "key [redacted] here" });
  });
});

describe("traceSink", () => {
  it("stores events in order, forwards them with seq, and keeps the run row in step", async () => {
    const runId = await newRun();
    const seen: [string, number | null][] = [];
    const sink = traceSink(t.db, runId, (e, seq) => seen.push([e.type, seq]));
    const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1 };
    void sink.emit({ type: "run_started", runId, provider: "fake", model: "fake", request: "hi" });
    void sink.emit({ type: "text_delta", text: "h" });
    void sink.emit({
      type: "turn_finished",
      turn: 1,
      model: "fake",
      stopReason: "tool_use",
      usage,
      costMicros: 140,
      latencyMs: 3,
    });
    await sink.emit({
      type: "approval_requested",
      actionId: "a",
      callId: "c",
      tool: "refund_order",
      input: {},
      preview: { summary: "s", details: {} },
    });
    expect((await getRun(t.db, storeId, runId))?.status).toBe("awaiting_approval");
    await sink.emit({ type: "approval_resolved", actionId: "a", decision: "approved", ok: true });
    expect((await getRun(t.db, storeId, runId))?.status).toBe("running");
    await sink.emit({
      type: "turn_finished",
      turn: 2,
      model: "fake",
      stopReason: "end_turn",
      usage,
      costMicros: 140,
      latencyMs: 3,
    });
    const mid = await getRun(t.db, storeId, runId);
    expect(mid).toMatchObject({
      turns: 2,
      costMicros: 280,
      usage: { inputTokens: 200, outputTokens: 40, cacheReadTokens: 10, cacheWriteTokens: 2 },
    });
    await sink.emit({
      type: "run_finished",
      status: "finished",
      turns: 2,
      usage: { inputTokens: 200, outputTokens: 40, cacheReadTokens: 10, cacheWriteTokens: 2 },
      costMicros: 280,
    });
    await sink.flush();

    expect(seen).toEqual([
      ["text_delta", null],
      ["run_started", 1],
      ["turn_finished", 2],
      ["approval_requested", 3],
      ["approval_resolved", 4],
      ["turn_finished", 5],
      ["run_finished", 6],
    ]);
    const run = await getRun(t.db, storeId, runId);
    expect(run).toMatchObject({ status: "finished", turns: 2, costMicros: 280, error: null });
    expect(run?.finishedAt).toBeInstanceOf(Date);
  });
});
