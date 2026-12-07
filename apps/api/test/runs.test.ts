/**
 * Runs over HTTP (D4, D8, D9, D12): SSE with replay and reconnect, approvals that resume the run
 * and execute exactly once, decline, stop while waiting, multi-turn conversations, and the
 * per-session rate limit and daily spend cap. The provider is always the scripted fake.
 */
import { lastToolResult, type FakeTurn } from "@deskhand/agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { demo, listen, readSse, setup, waitFor, type Harness } from "./helpers.js";

let h: Harness;
let base: string;
let s: { cookie: string; storeId: string };

beforeAll(async () => {
  h = await setup();
  base = await listen(h.app);
  s = await demo(h.app);
});
afterAll(() => h.close());

type Started = { runId: string; conversationId: string };

async function post(cookie: string, url: string, body?: unknown) {
  return h.app.inject({
    method: "POST",
    url,
    headers: { cookie },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
}

async function startRun(cookie: string, message: string, conversationId: string | null = null, script?: FakeTurn[]) {
  if (script) h.scripts.push(script);
  const res = await post(cookie, "/api/runs", { message, conversationId });
  if (res.statusCode !== 202) throw new Error(`start failed ${res.statusCode} ${res.body}`);
  return res.json<Started>();
}

async function runStatus(cookie: string, runId: string) {
  const res = await h.app.inject({ method: "GET", url: `/api/runs/${runId}`, headers: { cookie } });
  return res.json<{ run: { status: string; reason: string | null }; events: { type: string; seq: number }[] }>();
}

const finished = (cookie: string, runId: string) =>
  waitFor(async () => {
    const r = await runStatus(cookie, runId);
    return ["finished", "failed", "stopped"].includes(r.run.status) && h.app.ctx.registry.byId(runId) === undefined
      ? r
      : null;
  });

const sse = (cookie: string, runId: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/runs/${runId}/events`, { headers: { cookie, ...headers } });

/** get_order 1042 -> refund_payment (full) -> a closing line. */
function refundScript(after: string): FakeTurn[] {
  return [
    { text: "Looking up the order.", toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] },
    (req) => {
      const order = JSON.parse(lastToolResult(req)!.content) as { payments: { id: string }[] };
      return {
        toolCalls: [
          {
            name: "refund_payment",
            input: { paymentId: order.payments[0]!.id, amountCents: 12000, reason: "Customer asked" },
          },
        ],
      };
    },
    (req) => ({ text: `${after} ${lastToolResult(req)!.content.slice(0, 20)}` }),
  ];
}

async function pendingAction(cookie: string, runId: string) {
  return waitFor(async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/actions?status=pending", headers: { cookie } });
    return res
      .json<{ items: { id: string; runId: string; summary: string; details: unknown }[] }>()
      .items.find((a) => a.runId === runId);
  });
}

async function refundsOn1042(storeId: string) {
  return h.t.db
    .selectFrom("refunds")
    .innerJoin("payments", "payments.id", "refunds.payment_id")
    .innerJoin("orders", "orders.id", "payments.order_id")
    .select(["refunds.amount_cents", "refunds.pending_action_id"])
    .where("orders.number", "=", 1042)
    .where("refunds.store_id", "=", storeId)
    .execute();
}

describe("runs and SSE (D12)", () => {
  it("streams a run live, then replays it after Last-Event-ID", async () => {
    // Hold the second model turn until the stream is connected, so the client sees live events.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { runId, conversationId } = await startRun(s.cookie, "Who bought order 1042?", null, [
      { toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] },
      async () => {
        await gate;
        return { text: "Order 1042 was bought by Ada Park." };
      },
    ]);
    expect(conversationId).toMatch(/^[0-9a-f-]{36}$/);

    const res = await sse(s.cookie, runId);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reading = readSse(res);
    await waitFor(async () => (await runStatus(s.cookie, runId)).events.some((e) => e.type === "tool_finished"));
    release();
    const events = await reading;

    const types = events.map((e) => e.event);
    expect(types[0]).toBe("run_started");
    expect(types).toContain("tool_started");
    expect(types).toContain("text_delta");
    expect(types.at(-1)).toBe("run_finished");
    // Stored events carry ids in order; text_delta has none.
    const ids = events.filter((e) => e.event !== "text_delta").map((e) => e.id);
    expect(ids.every((id) => typeof id === "number")).toBe(true);
    expect(ids).toEqual([...ids].sort((x, y) => x! - y!));
    expect(new Set(ids).size).toBe(ids.length);
    expect(events.filter((e) => e.event === "text_delta").every((e) => e.id === null)).toBe(true);
    const deltas = events
      .filter((e) => e.event === "text_delta")
      .map((e) => e.data.text)
      .join("");
    expect(deltas).toBe("Order 1042 was bought by Ada Park.");

    // Reconnect: only events after the given id, and the stream closes after run_finished.
    const third = ids[2]!;
    const again = await readSse(await sse(s.cookie, runId, { "last-event-id": String(third) }));
    expect(again[0]!.id).toBe(third + 1);
    expect(again.every((e) => e.id! > third)).toBe(true);
    expect(again.at(-1)!.event).toBe("run_finished");
    const viaQuery = await readSse(
      await fetch(`${base}/api/runs/${runId}/events?after=${ids.at(-2)}`, { headers: { cookie: s.cookie } }),
    );
    expect(viaQuery.map((e) => e.event)).toEqual(["run_finished"]);

    const trace = await runStatus(s.cookie, runId);
    expect(trace.run.status).toBe("finished");
    expect(trace.events.map((e) => e.seq)).toEqual(ids);
  });

  it("lists runs and returns the conversation transcript", async () => {
    const { runId, conversationId } = await startRun(s.cookie, "Say hi", null, [{ text: "Hi there." }]);
    await finished(s.cookie, runId);
    const list = (
      await h.app.inject({
        method: "GET",
        url: `/api/runs?conversationId=${conversationId}`,
        headers: { cookie: s.cookie },
      })
    ).json<{ items: { id: string; request: string }[] }>();
    expect(list.items).toEqual([expect.objectContaining({ id: runId, request: "Say hi" })]);
    const conv = (
      await h.app.inject({ method: "GET", url: `/api/conversations/${conversationId}`, headers: { cookie: s.cookie } })
    ).json();
    expect(conv.messages).toEqual([
      { role: "user", text: "Say hi", runId },
      { role: "assistant", text: "Hi there.", runId },
    ]);
    expect(conv.runs[0]).toMatchObject({ id: runId, status: "finished", costMicros: 140 });
  });

  it("validates the body and the conversation", async () => {
    expect((await post(s.cookie, "/api/runs", { message: "", conversationId: null })).statusCode).toBe(400);
    expect((await post(s.cookie, "/api/runs", { message: "x".repeat(4001), conversationId: null })).statusCode).toBe(
      400,
    );
    const other = await post(s.cookie, "/api/runs", {
      message: "hi",
      conversationId: "00000000-0000-4000-8000-000000000000",
    });
    expect(other.statusCode).toBe(404);
  });
});

describe("approvals over HTTP (D4)", () => {
  it("approve resumes the run, executes once; a second approve is 409", async () => {
    const t = await demo(h.app);
    const { runId } = await startRun(t.cookie, "Refund order 1042", null, refundScript("Done."));
    const action = await pendingAction(t.cookie, runId);
    expect(action.summary).toContain("$120.00");
    expect(action.details).toBeTruthy();
    // The action row exists a moment before approval_requested is stored and the status flips.
    await waitFor(async () => (await runStatus(t.cookie, runId)).run.status === "awaiting_approval");

    const [first, second] = await Promise.all([
      post(t.cookie, `/api/actions/${action.id}/approve`),
      post(t.cookie, `/api/actions/${action.id}/approve`),
    ]);
    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const okRes = first.statusCode === 200 ? first : second;
    expect(okRes.json()).toMatchObject({ actionId: action.id, status: "executed" });

    const trace = await finished(t.cookie, runId);
    expect(trace.run.status).toBe("finished");
    const resolved = trace.events.filter((e) => e.type === "approval_resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ decision: "approved", ok: true });
    const refunds = await refundsOn1042(t.storeId);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ amount_cents: 12000, pending_action_id: action.id });
    expect((await post(t.cookie, `/api/actions/${action.id}/approve`)).statusCode).toBe(409);
    // The model saw the executed outcome.
    expect(h.providers.at(-1)!.requests.at(-1)!.messages.at(-1)!.blocks[0]).toMatchObject({ type: "tool_result" });
  });

  it("decline resumes the run with nothing done", async () => {
    const t = await demo(h.app);
    const { runId } = await startRun(t.cookie, "Refund order 1042", null, refundScript("OK, not refunded."));
    const action = await pendingAction(t.cookie, runId);
    const res = await post(t.cookie, `/api/actions/${action.id}/decline`);
    expect(res.json()).toEqual({ actionId: action.id, status: "declined" });
    const trace = await finished(t.cookie, runId);
    expect(trace.run.status).toBe("finished");
    expect(trace.events.find((e) => e.type === "approval_resolved")).toMatchObject({ decision: "declined" });
    expect(await refundsOn1042(t.storeId)).toHaveLength(0);
    expect((await post(t.cookie, `/api/actions/${action.id}/approve`)).statusCode).toBe(409);
  });

  it("stop while awaiting approval declines the action and ends the run", async () => {
    const t = await demo(h.app);
    const { runId } = await startRun(t.cookie, "Refund order 1042", null, refundScript("unused"));
    const action = await pendingAction(t.cookie, runId);
    const stream = readSse(await sse(t.cookie, runId));
    const stop = await post(t.cookie, `/api/runs/${runId}/stop`);
    expect(stop.statusCode).toBe(202);
    const trace = await finished(t.cookie, runId);
    expect(trace.run.status).toBe("stopped");
    expect(trace.run.reason).toBe("aborted");
    const events = await stream;
    expect(events.at(-1)).toMatchObject({ event: "run_finished", data: { status: "stopped", reason: "aborted" } });
    const after = await h.app.inject({ method: "GET", url: "/api/actions", headers: { cookie: t.cookie } });
    expect(
      after.json<{ items: { id: string; status: string }[] }>().items.find((a) => a.id === action.id)!.status,
    ).toBe("declined");
    expect((await post(t.cookie, `/api/actions/${action.id}/approve`)).statusCode).toBe(409);
    expect(await refundsOn1042(t.storeId)).toHaveLength(0);
  });

  it("a second run on a busy conversation is a conflict", async () => {
    const t = await demo(h.app);
    const { runId, conversationId } = await startRun(t.cookie, "Refund order 1042", null, refundScript("x"));
    await pendingAction(t.cookie, runId);
    const res = await post(t.cookie, "/api/runs", { message: "again", conversationId });
    expect(res.statusCode).toBe(409);
    await post(t.cookie, `/api/runs/${runId}/stop`);
    await finished(t.cookie, runId);
  });
});

describe("conversations", () => {
  it("the next run continues from the previous run's messages", async () => {
    const t = await demo(h.app);
    const first = await startRun(t.cookie, "Look up order 1042", null, [
      { toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] },
      { text: "Order 1042: Ada Park, $120.00." },
    ]);
    await finished(t.cookie, first.runId);
    const second = await startRun(t.cookie, "And when was it placed?", first.conversationId, [
      { text: "Six days ago." },
    ]);
    expect(second.conversationId).toBe(first.conversationId);
    await finished(t.cookie, second.runId);

    const seen = h.providers.at(-1)!.requests[0]!.messages;
    const texts = seen.flatMap((m) => m.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])));
    expect(texts).toContain("Look up order 1042");
    expect(texts).toContain("Order 1042: Ada Park, $120.00.");
    expect(texts.at(-1)).toBe("And when was it placed?");
    expect(seen.some((m) => m.blocks.some((b) => b.type === "tool_result"))).toBe(true);

    const conv = (
      await h.app.inject({
        method: "GET",
        url: `/api/conversations/${first.conversationId}`,
        headers: { cookie: t.cookie },
      })
    ).json<{ messages: { role: string; text: string }[] }>();
    expect(conv.messages.map((m) => m.text)).toEqual([
      "Look up order 1042",
      "Order 1042: Ada Park, $120.00.",
      "And when was it placed?",
      "Six days ago.",
    ]);
  });
});

describe("limits (D9)", () => {
  it("rate-limits runs per session per hour", async () => {
    const limited = await setup({ runsPerHour: 2 });
    try {
      const u = await demo(limited.app);
      const start = () =>
        limited.app.inject({
          method: "POST",
          url: "/api/runs",
          headers: { cookie: u.cookie },
          payload: { message: "hi", conversationId: null },
        });
      expect((await start()).statusCode).toBe(202);
      expect((await start()).statusCode).toBe(202);
      const third = await start();
      expect(third.statusCode).toBe(429);
      expect(third.json().error.code).toBe("rate_limited");
      // Another session has its own budget.
      const v = await demo(limited.app);
      const other = await limited.app.inject({
        method: "POST",
        url: "/api/runs",
        headers: { cookie: v.cookie },
        payload: { message: "hi", conversationId: null },
      });
      expect(other.statusCode).toBe(202);
      await waitFor(async () => limited.app.ctx.registry.size === 0);
    } finally {
      await limited.close();
    }
  });

  it("refuses to start a run once today's spend reaches the cap", async () => {
    // One fake turn costs 140 micro-dollars.
    const capped = await setup({ dailySpendCapMicros: 140 });
    try {
      const u = await demo(capped.app);
      const start = () =>
        capped.app.inject({
          method: "POST",
          url: "/api/runs",
          headers: { cookie: u.cookie },
          payload: { message: "hi", conversationId: null },
        });
      const first = await start();
      expect(first.statusCode).toBe(202);
      await waitFor(async () => capped.app.ctx.registry.size === 0);
      const second = await start();
      expect(second.statusCode).toBe(429);
      expect(second.json().error.code).toBe("spend_cap");
    } finally {
      await capped.close();
    }
  });
});

describe("restart recovery", () => {
  it("closes chat runs a previous process left running and declines their approvals", async () => {
    const { recoverInterruptedRuns } = await import("../src/runs/service.js");
    const { createRun, createPendingAction, listRunEvents } = await import("@deskhand/agent");
    const t = await demo(h.app);
    const runId = await createRun(h.t.db, { storeId: t.storeId, source: "chat", provider: "fake", model: "fake" });
    const evalRun = await createRun(h.t.db, { storeId: t.storeId, source: "eval", provider: "fake", model: "fake" });
    const action = await createPendingAction(h.t.db, {
      storeId: t.storeId,
      runId,
      source: "chat",
      tool: "issue_credit",
      input: {},
      summary: "x",
      now: new Date(),
    });
    expect(await recoverInterruptedRuns(h.app.ctx)).toBeGreaterThanOrEqual(1);
    const r = await runStatus(t.cookie, runId);
    expect(r.run).toMatchObject({ status: "failed", reason: "interrupted" });
    const events = await listRunEvents(h.t.db, { storeId: t.storeId, runId });
    expect(events.at(-1)!.type).toBe("run_finished");
    // The approval is closed in the trace too: its card must not keep asking for a decision.
    // Not "expired" (that is an approval window running out): closed because the run was cut off.
    expect(events.at(-2)).toMatchObject({
      type: "approval_resolved",
      actionId: action.id,
      decision: "declined",
      reason: "run_interrupted",
    });
    expect((await post(t.cookie, `/api/actions/${action.id}/approve`)).statusCode).toBe(409);
    expect((await runStatus(t.cookie, evalRun)).run.status).toBe("running");
  });
});
