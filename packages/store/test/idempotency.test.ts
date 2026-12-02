import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import { addNote, executeRefund, hashInput, seedStore, stableStringify, withIdempotency } from "../src/index.js";
import { AS_OF, NOW, orderIds } from "./helpers.js";

let t: TestDb;
let storeId: string;
beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF }));
});
afterAll(async () => {
  await t.drop();
});

describe("D3 idempotency", () => {
  it("hashes input with sorted keys", () => {
    expect(stableStringify({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}',
    );
    expect(hashInput({ a: 1, b: 2 })).toBe(hashInput({ b: 2, a: 1 }));
  });

  it("replaying a key returns the first result and writes one refund", async () => {
    const { paymentIds } = await orderIds(t.db, storeId, 1042);
    const ctx = { db: t.db, storeId, now: NOW, idempotencyKey: "run1:call1" };
    const input = { paymentId: paymentIds[0]!, amountCents: 1000, reason: "replay test" };
    const first = await executeRefund(ctx, input);
    const again = await executeRefund(ctx, { ...input });
    const parallel = await Promise.all([executeRefund(ctx, input), executeRefund(ctx, input)]);
    expect(again).toEqual(first);
    expect(parallel).toEqual([first, first]);
    const rows = await t.db.selectFrom("refunds").select("id").where("payment_id", "=", paymentIds[0]!).execute();
    expect(rows).toHaveLength(1);
  });

  it("same key with different input (or another tool) is a conflict and writes nothing", async () => {
    const { paymentIds, customerId } = await orderIds(t.db, storeId, 1150);
    const ctx = { db: t.db, storeId, now: NOW, idempotencyKey: "run1:call2" };
    await executeRefund(ctx, { paymentId: paymentIds[0]!, amountCents: 500, reason: "first" });
    await expect(
      executeRefund(ctx, { paymentId: paymentIds[0]!, amountCents: 600, reason: "first" }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(addNote(ctx, { customerId, order: null, body: "hi", author: "agent" })).rejects.toMatchObject({
      code: "conflict",
    });
    const rows = await t.db.selectFrom("refunds").select("id").where("payment_id", "=", paymentIds[0]!).execute();
    expect(rows).toHaveLength(1);
  });

  it("a failed write stores no key, so the same key can succeed later", async () => {
    let calls = 0;
    await expect(
      withIdempotency(t.db, storeId, "k-fail", "x", { a: 1 }, async () => {
        calls++;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const r = await withIdempotency(t.db, storeId, "k-fail", "x", { a: 1 }, async () => ({ ok: ++calls }));
    expect(r).toEqual({ ok: 2 });
  });

  it("keys are per store", async () => {
    const other = await seedStore(t.db, { asOf: AS_OF, seed: 2 });
    const a = await withIdempotency(t.db, storeId, "shared-key", "x", { a: 1 }, async () => "A");
    const b = await withIdempotency(t.db, other.storeId, "shared-key", "x", { a: 2 }, async () => "B");
    expect([a, b]).toEqual(["A", "B"]);
  });
});
