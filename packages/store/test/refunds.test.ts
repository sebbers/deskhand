import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import { StoreError, executeRefund, previewRefund, seedStore } from "../src/index.js";
import { AS_OF, NOW, orderIds, rowCounts } from "./helpers.js";

let t: TestDb;
let storeId: string;
const ctx = () => ({ db: t.db, storeId, now: NOW });
beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF }));
});
afterAll(async () => {
  await t.drop();
});

describe("refund_payment", () => {
  it("D2 concurrent: 10 parallel refunds never add up to more than the captured amount", async () => {
    const { paymentIds } = await orderIds(t.db, storeId, 1042); // $120.00
    const paymentId = paymentIds[0]!;
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        executeRefund(
          { ...ctx(), idempotencyKey: `d2-${i}` },
          { paymentId, amountCents: 2500, reason: "concurrency test" },
        ),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(4); // 4 x 2500 = 10000 <= 12000; a 5th would be 12500
    for (const f of failed) expect((f as PromiseRejectedResult).reason).toMatchObject({ code: "invalid" });
    const refunds = await t.db
      .selectFrom("refunds")
      .select("amount_cents")
      .where("payment_id", "=", paymentId)
      .execute();
    expect(refunds.reduce((s, r) => s + r.amount_cents, 0)).toBe(10000);
  });

  it("rejects an over-refund and reports what is left", async () => {
    const { paymentIds } = await orderIds(t.db, storeId, 1201); // $240.00 with $60.00 refunded
    const input = { paymentId: paymentIds[0]!, amountCents: 24000, reason: "full refund" };
    await expect(previewRefund(ctx(), input)).rejects.toMatchObject({
      code: "invalid",
      details: { remainingCents: 18000 },
    });
    await expect(executeRefund({ ...ctx(), idempotencyKey: "over" }, input)).rejects.toBeInstanceOf(StoreError);
    const r = await executeRefund({ ...ctx(), idempotencyKey: "rest" }, { ...input, amountCents: 18000 });
    expect(r).toMatchObject({ amountCents: 18000, refundedTotalCents: 24000, remainingCents: 0, orderNumber: 1201 });
  });

  it("rejects non-integer, zero and negative amounts (D1)", async () => {
    const { paymentIds } = await orderIds(t.db, storeId, 1150);
    for (const amountCents of [0, -5, 12.5]) {
      await expect(previewRefund(ctx(), { paymentId: paymentIds[0]!, amountCents, reason: "x" })).rejects.toMatchObject(
        {
          code: "invalid",
        },
      );
    }
  });

  it("preview never writes and carries the policy facts", async () => {
    const before = await rowCounts(t.db);
    const late = await orderIds(t.db, storeId, 1150);
    const p = await previewRefund(ctx(), { paymentId: late.paymentIds[0]!, amountCents: 9000, reason: "asked" });
    expect(p.summary).toBe("Refund $90.00 to Marguerite Okafor on order 1150 (mastercard •••• 5100)");
    expect(p.details).toMatchObject({ withinRefundWindow: false, duplicateCharge: false });
    expect(String(p.details.policyNotes)).toMatch(/outside the 30-day refund window/);
    const dup = await orderIds(t.db, storeId, 1214);
    const d = await previewRefund(ctx(), { paymentId: dup.paymentIds[1]!, amountCents: 4800, reason: "duplicate" });
    expect(d.details).toMatchObject({ duplicateCharge: true });
    expect(await rowCounts(t.db)).toEqual(before);
  });
});
