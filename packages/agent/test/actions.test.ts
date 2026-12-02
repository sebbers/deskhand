/** Pending actions (D4, D10): atomic decisions, stored input, tokens, expiry. Real Postgres. */
import { StoreError } from "@deskhand/store";
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { confirmAction, createPendingAction, decideAction, getPendingAction } from "../src/actions.js";
import { createStore, memoryCatalog, NOW } from "./helpers.js";

let t: TestDb;
let storeId: string;
let otherStoreId: string;
let cat: ReturnType<typeof memoryCatalog>;

beforeAll(async () => {
  t = await createTestDb();
  storeId = await createStore(t.db, "A");
  otherStoreId = await createStore(t.db, "B");
});
afterAll(async () => t?.drop());
beforeEach(() => {
  cat = memoryCatalog();
});

const pending = (input: Record<string, unknown> = { orderNumber: 1043, amountCents: 500, reason: null }, extra = {}) =>
  createPendingAction(t.db, {
    storeId,
    runId: null,
    source: "chat",
    tool: "refund_order",
    input,
    summary: "Refund",
    now: NOW,
    ...extra,
  });

const decide = (actionId: string, decision: "approved" | "declined", over: { storeId?: string; now?: Date } = {}) =>
  decideAction(t.db, {
    storeId: over.storeId ?? storeId,
    actionId,
    decision,
    decidedBy: "staff:test",
    tools: cat.tools,
    now: over.now ?? NOW,
  });

const conflict = (status: string) => expect.objectContaining({ code: "conflict", details: { status } });

describe("decideAction", () => {
  it("double approve executes once (also when concurrent)", async () => {
    const a = await pending();
    const results = await Promise.allSettled([decide(a.id, "approved"), decide(a.id, "approved")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(StoreError);
    expect(cat.executions.refund).toBe(1);
    expect(cat.refunds[0]!.key).toBe(a.id); // idempotency key = action id (D3)
    await expect(decide(a.id, "approved")).rejects.toEqual(conflict("executed"));
    expect(cat.executions.refund).toBe(1);
    const stored = await getPendingAction(t.db, storeId, a.id);
    expect(stored).toMatchObject({
      status: "executed",
      decidedBy: "staff:test",
      result: { refundedCents: 500, orderNumber: 1043 },
    });
  });

  it("approve after decline fails and nothing runs", async () => {
    const a = await pending();
    expect(await decide(a.id, "declined")).toEqual({ actionId: a.id, status: "declined" });
    await expect(decide(a.id, "approved")).rejects.toEqual(conflict("declined"));
    expect(cat.executions.refund).toBe(0);
  });

  it("another store's action is not found (D13)", async () => {
    const a = await pending();
    await expect(decide(a.id, "approved", { storeId: otherStoreId })).rejects.toMatchObject({ code: "not_found" });
    await expect(decide("not-a-uuid", "approved")).rejects.toMatchObject({ code: "not_found" });
    expect((await getPendingAction(t.db, storeId, a.id))?.status).toBe("pending");
  });

  it("an expired action can't be approved and is marked expired", async () => {
    const a = await pending(undefined, { ttlMs: 1000 });
    await expect(decide(a.id, "approved", { now: new Date(NOW.getTime() + 1000) })).rejects.toEqual(
      conflict("expired"),
    );
    expect((await getPendingAction(t.db, storeId, a.id))?.status).toBe("expired");
    await expect(decide(a.id, "approved")).rejects.toEqual(conflict("expired"));
    expect(cat.executions.refund).toBe(0);
  });

  it("executes exactly the stored input, whatever the caller passes", async () => {
    const a = await pending({ orderNumber: 1043, amountCents: 700, reason: "dup" });
    // decideAction has no input parameter; extra fields are ignored.
    const sneaky = {
      storeId,
      actionId: a.id,
      decision: "approved",
      decidedBy: "x",
      tools: cat.tools,
      now: NOW,
      input: { amountCents: 9900 },
    };
    const res = await decideAction(t.db, sneaky as Parameters<typeof decideAction>[1]);
    expect(res).toEqual({ actionId: a.id, status: "executed", result: { refundedCents: 700, orderNumber: 1043 } });
    expect(cat.refunds).toEqual([{ orderNumber: 1043, amountCents: 700, key: a.id, storeId }]);
  });

  it("re-validates the stored input and records store errors as failed", async () => {
    const bad = await pending({ orderNumber: 1043, amountCents: -5, reason: null });
    expect(await decide(bad.id, "approved")).toMatchObject({ status: "failed", error: { code: "invalid_input" } });
    const tooMuch = await pending({ orderNumber: 1043, amountCents: 999_999, reason: null });
    expect(await decide(tooMuch.id, "approved")).toMatchObject({ status: "failed", error: { code: "invalid" } });
    expect((await getPendingAction(t.db, storeId, tooMuch.id))?.status).toBe("failed");
    expect(cat.executions.refund).toBe(0);
  });
});

describe("confirmAction (D10)", () => {
  it("issues a token, stores only its hash, and executes once by token", async () => {
    const a = await pending(undefined, { source: "mcp", issueToken: true });
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await t.db
      .selectFrom("pending_actions")
      .select("confirmation_token_hash")
      .where("id", "=", a.id)
      .executeTakeFirstOrThrow();
    expect(row.confirmation_token_hash?.length).toBe(32);
    expect(row.confirmation_token_hash?.toString("utf8")).not.toContain(a.token);

    const res = await confirmAction(t.db, { storeId, token: a.token!, tools: cat.tools, now: NOW });
    expect(res.status).toBe("executed");
    expect((await getPendingAction(t.db, storeId, a.id))?.decidedBy).toBe("mcp");
    await expect(confirmAction(t.db, { storeId, token: a.token!, tools: cat.tools, now: NOW })).rejects.toEqual(
      conflict("executed"),
    );
    expect(cat.executions.refund).toBe(1);
  });

  it("rejects a token for another store, an unknown token and an expired one", async () => {
    const a = await pending(undefined, { source: "mcp", issueToken: true });
    await expect(
      confirmAction(t.db, { storeId: otherStoreId, token: a.token!, tools: cat.tools, now: NOW }),
    ).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(confirmAction(t.db, { storeId, token: "nope", tools: cat.tools, now: NOW })).rejects.toMatchObject({
      code: "not_found",
    });
    const late = new Date(NOW.getTime() + 11 * 60 * 1000); // MCP tokens live 10 minutes
    await expect(confirmAction(t.db, { storeId, token: a.token!, tools: cat.tools, now: late })).rejects.toEqual(
      conflict("expired"),
    );
    expect(cat.executions.refund).toBe(0);
  });
});
