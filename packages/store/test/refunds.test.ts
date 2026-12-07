import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  StoreError,
  duplicateChargeState,
  executeRefund,
  getOrder,
  listOrdersPage,
  previewRefund,
  seedStore,
} from "../src/index.js";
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

  it("an order charged twice: refunding either charge is the duplicate refund and keeps the license; a second refund is not", async () => {
    const { paymentIds } = await orderIds(t.db, storeId, 1214); // two $48.00 payments, order total $48.00
    // What the order page and the orders list say about the same order (the badge).
    const badge = async () => {
      const order = await getOrder(ctx(), 1214);
      const listed = (await listOrdersPage(ctx(), { q: "1214" })).items.find((o) => o.number === 1214)!;
      expect(listed.flags.duplicateCharge).toBe(order.duplicateCharge);
      expect(listed.flags.duplicateChargeRefunded).toBe(order.duplicateChargeRefunded);
      return { charged: order.duplicateCharge, refunded: order.duplicateChargeRefunded };
    };
    expect(await badge()).toEqual({ charged: true, refunded: false });
    const preview = (paymentId: string, amountCents = 4800) =>
      previewRefund(ctx(), { paymentId, amountCents, reason: "Charged twice" });

    // Whichever of the two charges is returned, the customer has still paid for the order once.
    for (const paymentId of paymentIds) {
      const p = await preview(paymentId);
      expect(p.details).toMatchObject({
        duplicateCharge: true,
        orderTotalCents: 4800,
        orderPaidCents: 9600,
        orderPaidAfterCents: 4800,
        paymentAmountCents: 4800,
        remainingAfterCents: 0,
      });
      const notes = (p.details.policyNotes as string[]).join(" ");
      expect(notes).toMatch(/charged twice.*\$96\.00 paid for a \$48\.00 order/);
      expect(notes).toMatch(/keeps the license/);
      expect(notes).not.toMatch(/revoke/);
    }
    // Part of the overpayment is still the overpayment.
    expect((await preview(paymentIds[0]!, 1000)).details).toMatchObject({ duplicateCharge: true });
    // A partial refund of the extra leaves some of it held: still outstanding everywhere.
    await executeRefund(
      { ...ctx(), idempotencyKey: "dup-1214-part" },
      { paymentId: paymentIds[1]!, amountCents: 1000, reason: "Duplicate charge, part" },
    );
    expect(await badge()).toEqual({ charged: true, refunded: false });
    expect((await preview(paymentIds[1]!, 3800)).details).toMatchObject({ duplicateCharge: true });

    await executeRefund(
      { ...ctx(), idempotencyKey: "dup-1214" },
      { paymentId: paymentIds[1]!, amountCents: 3800, reason: "Duplicate charge" },
    );
    // The preview stops calling a refund "the duplicate" at the same moment the badge turns calm.
    expect(await badge()).toEqual({ charged: true, refunded: true });
    // The duplicate is gone: refunding the remaining charge is refunding the purchase itself.
    const second = await preview(paymentIds[0]!);
    expect(second.details).toMatchObject({ duplicateCharge: false, orderPaidCents: 4800, orderPaidAfterCents: 0 });
    const notes = (second.details.policyNotes as string[]).join(" ");
    expect(notes).toMatch(/duplicate charge on this order has already been refunded/);
    expect(notes).toMatch(/FMT-FBRA-1214-QM4N: policy is to revoke unless staff said to keep/);
  });

  it("duplicate charge state: one rule from the payments", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 4, 10, min));
    const twice = [
      { id: "a", captured_at: at(0), amount_cents: 4800 },
      { id: "b", captured_at: at(4), amount_cents: 4800 },
    ];
    expect(duplicateChargeState(twice, 4800, 0)).toMatchObject({ state: "outstanding", overpaidCents: 4800 });
    expect(duplicateChargeState(twice, 4800, 1000)).toMatchObject({ state: "outstanding", overpaidCents: 3800 });
    expect(duplicateChargeState(twice, 4800, 4800)).toMatchObject({ state: "refunded", overpaidCents: 0 });
    expect(duplicateChargeState(twice, 4800, 9600)).toMatchObject({ state: "refunded", paidCents: 0 });
    // One payment, or two far apart, was never a duplicate, refunded or not.
    expect(duplicateChargeState([twice[0]!], 4800, 4800).state).toBe("none");
    const apart = [twice[0]!, { id: "c", captured_at: at(40), amount_cents: 4800 }];
    expect(duplicateChargeState(apart, 9600, 0).state).toBe("none");
    // An order that was never charged twice is not "refunded" in the list or on its page.
    expect(duplicateChargeState([], 4800, 0).state).toBe("none");
  });
});
