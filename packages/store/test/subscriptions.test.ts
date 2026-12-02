import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  executeCancelSubscription,
  getSubscription,
  previewCancelSubscription,
  proration,
  seedStore,
} from "../src/index.js";
import { AS_OF, NOW, orderIds, rowCounts } from "./helpers.js";

let t: TestDb;
let storeId: string;
const ctx = (key = "k") => ({ db: t.db, storeId, now: NOW, idempotencyKey: key });
beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF }));
});
afterAll(async () => {
  await t.drop();
});

describe("proration", () => {
  it("rounds down to the cent and counts today as used", () => {
    expect(proration(18000, "2026-08-23", "2027-08-23", NOW)).toEqual({
      totalDays: 365,
      daysRemaining: 265,
      refundCents: 13068,
    });
    expect(proration(9900, "2026-01-01", "2027-01-01", new Date("2026-12-31T23:00:00Z")).refundCents).toBe(27); // 9900/365 = 27.12
    expect(proration(9900, "2026-01-01", "2027-01-01", new Date("2027-02-01T00:00:00Z")).refundCents).toBe(0);
    expect(proration(9900, "2026-12-01", "2027-12-01", new Date("2026-11-20T00:00:00Z")).refundCents).toBe(9900);
    expect(proration(1, "2026-01-01", "2026-01-01", NOW).refundCents).toBe(0);
  });
});

describe("cancel_subscription", () => {
  it("period_end sets the flag, no refund; doing it twice is invalid", async () => {
    const owen = await orderIds(t.db, storeId, 1075);
    const id = owen.subscriptionIds[0]!;
    const before = await rowCounts(t.db);
    const p = await previewCancelSubscription(ctx(), { subscriptionId: id, when: "period_end" });
    expect(p.details).toMatchObject({ refundCents: 0, when: "period_end" });
    expect(await rowCounts(t.db)).toEqual(before);
    const r = await executeCancelSubscription(ctx("c1"), { subscriptionId: id, when: "period_end" });
    expect(r).toMatchObject({ status: "active", cancelAtPeriodEnd: true, refundCents: 0 });
    await expect(
      executeCancelSubscription(ctx("c2"), { subscriptionId: id, when: "period_end" }),
    ).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("now cancels and refunds the prorated amount on the order payment in one transaction", async () => {
    const owen = await orderIds(t.db, storeId, 1075);
    const id = owen.subscriptionIds[0]!;
    const p = await previewCancelSubscription(ctx(), { subscriptionId: id, when: "now" });
    expect(p.details).toMatchObject({ refundCents: 13068, daysRemaining: 265, refundPaymentId: owen.paymentIds[0] });
    const r = await executeCancelSubscription(ctx("c3"), { subscriptionId: id, when: "now" });
    expect(r).toMatchObject({ status: "canceled", refundCents: 13068 });
    const refunds = await t.db
      .selectFrom("refunds")
      .select(["amount_cents", "payment_id"])
      .where("id", "=", r.refundId!)
      .execute();
    expect(refunds).toEqual([{ amount_cents: 13068, payment_id: owen.paymentIds[0] }]);
    expect((await getSubscription({ db: t.db, storeId, now: NOW }, id)).status).toBe("canceled");
    await expect(executeCancelSubscription(ctx("c4"), { subscriptionId: id, when: "now" })).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("the cancel-at-period-end fixture rejects another period_end cancel but allows now", async () => {
    const hana = await orderIds(t.db, storeId, 1016);
    const id = hana.subscriptionIds[0]!;
    await expect(previewCancelSubscription(ctx(), { subscriptionId: id, when: "period_end" })).rejects.toMatchObject({
      code: "invalid",
    });
    const p = await previewCancelSubscription(ctx(), { subscriptionId: id, when: "now" });
    // 140 days used of 365 -> floor(9900 * 225 / 365) = 6102
    expect(p.details).toMatchObject({ refundCents: 6102, daysRemaining: 225 });
  });
});
