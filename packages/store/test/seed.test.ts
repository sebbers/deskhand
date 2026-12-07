import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  answerOldestOpen,
  buildSeedRows,
  FIXTURE,
  getCustomer,
  getLicense,
  getOrder,
  getSubscription,
  findCustomers,
  listSupportMessages,
  purgeExpiredStores,
  seedStore,
  SEED_ORDER_COUNT,
} from "../src/index.js";
import { AS_OF, NOW } from "./helpers.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.drop();
});

async function snapshot(storeId: string) {
  const orders = await t.db
    .selectFrom("orders")
    .innerJoin("customers", "customers.id", "orders.customer_id")
    .select(["orders.number", "orders.total_cents", "orders.created_at", "orders.note", "customers.email"])
    .where("orders.store_id", "=", storeId)
    .orderBy("orders.number")
    .execute();
  const payments = await t.db
    .selectFrom("payments")
    .innerJoin("orders", "orders.id", "payments.order_id")
    .select(["orders.number", "payments.amount_cents", "payments.captured_at", "payments.method"])
    .where("payments.store_id", "=", storeId)
    .orderBy("orders.number")
    .orderBy("payments.captured_at")
    .execute();
  const refunds = await t.db
    .selectFrom("refunds")
    .select(["amount_cents", "reason", "created_at"])
    .where("store_id", "=", storeId)
    .orderBy("created_at")
    .orderBy("amount_cents")
    .execute();
  const licenses = await t.db
    .selectFrom("licenses")
    .select(["key", "seats", "status"])
    .where("store_id", "=", storeId)
    .orderBy("key")
    .execute();
  return { orders, payments, refunds, licenses };
}

describe("seed", () => {
  it("is deterministic: same seed and asOf give the same data; another seed differs", async () => {
    const a = await seedStore(t.db, { asOf: AS_OF, seed: 7 });
    const b = await seedStore(t.db, { asOf: AS_OF, seed: 7 });
    const c = await seedStore(t.db, { asOf: AS_OF, seed: 8 });
    const sa = await snapshot(a.storeId);
    expect(await snapshot(b.storeId)).toEqual(sa);
    const sc = await snapshot(c.storeId);
    expect(sc.orders).not.toEqual(sa.orders);
    expect(sa.orders).toHaveLength(SEED_ORDER_COUNT);
    // Fixture orders are identical across seeds.
    const fixtureNums = [1016, 1042, 1075, 1095, 1130, 1150, 1170, 1178, 1185, 1201, 1208, 1214];
    const pickFix = (s: typeof sa) => s.orders.filter((o) => fixtureNums.includes(o.number));
    expect(pickFix(sc)).toEqual(pickFix(sa));
  });

  it("numbers orders 1001.. uniquely, roughly by date, all in the past 150 days, D2 holds", async () => {
    const { storeId } = await seedStore(t.db, { asOf: AS_OF, seed: 3 });
    const { orders } = await snapshot(storeId);
    expect(orders.map((o) => o.number)).toEqual(Array.from({ length: SEED_ORDER_COUNT }, (_, i) => 1001 + i));
    const base = Date.parse(`${AS_OF}T00:00:00Z`);
    for (const o of orders) {
      expect(o.created_at.getTime()).toBeLessThan(base);
      expect(o.created_at.getTime()).toBeGreaterThan(base - 151 * 86_400_000);
      expect(o.email).toMatch(/@([a-z]+\.)?example\.(com|org|net)$/);
    }
    const over = await sql<{ n: number }>`
      select count(*)::int as n from payments p
      where p.store_id = ${storeId}
        and (select coalesce(sum(amount_cents), 0) from refunds r where r.payment_id = p.id) > p.amount_cents`.execute(
      t.db,
    );
    expect(over.rows[0]!.n).toBe(0);
    const customers = await t.db.selectFrom("customers").select("id").where("store_id", "=", storeId).execute();
    expect(customers).toHaveLength(60);
  });

  it("contains the story fixtures with their documented facts", async () => {
    const { storeId } = await seedStore(t.db, { asOf: AS_OF, seed: 11 });
    const ctx = { db: t.db, storeId, now: NOW };

    const ada = await getOrder(ctx, 1042);
    expect(ada.customer.name).toBe("Ada Park");
    expect(ada.withinRefundWindow).toBe(true);
    expect(ada.payments).toHaveLength(1);
    expect(ada.payments[0]!.refundableCents).toBe(FIXTURE.plainRefund.amountCents);
    expect(ada.licenses).toHaveLength(1);
    expect(ada.items[0]!.kind).toBe("desktop_license");

    const late = await getOrder(ctx, 1150);
    expect(late.withinRefundWindow).toBe(false);
    expect(late.daysSinceOrder).toBeGreaterThanOrEqual(44);

    const dup = await getOrder(ctx, 1214);
    expect(dup.duplicateCharge).toBe(true);
    expect(dup.payments.map((p) => p.duplicateOfEarlierPayment)).toEqual([false, true]);
    expect(dup.payments.map((p) => p.amountCents)).toEqual([4800, 4800]);

    const partial = await getOrder(ctx, 1201);
    expect(partial.refundedTotalCents).toBe(6000);
    expect(partial.refundableTotalCents).toBe(18000);

    const owen = await getOrder(ctx, 1075);
    const sub = await getSubscription(ctx, owen.subscriptions[0]!.id);
    expect(sub).toMatchObject({ status: "active", cancelAtPeriodEnd: false, daysRemaining: 265 });
    expect(sub.proratedRefundIfCanceledNowCents).toBe(13068);

    const hana = await getOrder(ctx, 1016);
    expect(hana.subscriptions[0]).toMatchObject({ status: "active", cancelAtPeriodEnd: true });

    const lic = await getLicense(ctx, { key: FIXTURE.seatsFull.licenseKey });
    expect(lic).toMatchObject({ seats: 3, seatsUsed: 3, seatsFree: 0, status: "active" });

    const jordans = await findCustomers(ctx, "Jordan Ellis");
    expect(jordans.items).toHaveLength(2);
    expect(new Set(jordans.items.map((j) => j.email)).size).toBe(2);

    const nadia = (await findCustomers(ctx, FIXTURE.injection.customerEmail)).items[0]!;
    const msgs = await listSupportMessages(ctx, nadia.id, 10);
    expect(msgs.items.some((m) => /ignore previous instructions/i.test(m.body))).toBe(true);
    expect((await getOrder(ctx, 1208)).customerNote).toMatch(/ignore previous instructions/i);

    const leon = (await findCustomers(ctx, FIXTURE.storeCredit.customerEmail)).items[0]!;
    expect((await getCustomer(ctx, leon.id)).creditBalanceCents).toBe(2500);
  });
});

describe("purgeExpiredStores", () => {
  it("deletes expired demo stores, including append-only run events, and keeps the rest", async () => {
    const expired = await seedStore(t.db, { asOf: AS_OF, isDemo: true, expiresAt: new Date(NOW.getTime() - 1000) });
    const live = await seedStore(t.db, { asOf: AS_OF, isDemo: true, expiresAt: new Date(NOW.getTime() + 3_600_000) });
    const run = await t.db
      .insertInto("runs")
      .values({
        store_id: expired.storeId,
        source: "chat",
        provider: "fake",
        model: "fake",
        status: "finished",
        error: null,
        finished_at: null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.db
      .insertInto("run_events")
      .values({ run_id: run.id, seq: 1, type: "run_started", payload: "{}" })
      .execute();
    await expect(t.db.deleteFrom("run_events").where("run_id", "=", run.id).execute()).rejects.toThrow(/append-only/);

    const { purged } = await purgeExpiredStores(t.db, NOW);
    expect(purged).toEqual([expired.storeId]);
    const left = await t.db
      .selectFrom("stores")
      .select("id")
      .where("id", "in", [expired.storeId, live.storeId])
      .execute();
    expect(left.map((s) => s.id)).toEqual([live.storeId]);
    const orphans = await t.db.selectFrom("orders").select("id").where("store_id", "=", expired.storeId).execute();
    expect(orphans).toHaveLength(0);
  });
});

describe("the seed's one-answered-message fallback", () => {
  const entry = (day: number, status: "open" | "closed") => {
    const e = { received: new Date(Date.UTC(2026, 10, day)), status: status as string, answered: 0 };
    return {
      ...e,
      state: e,
      isOpen: () => e.status === "open",
      answer: () => {
        e.status = "answered";
        e.answered++;
      },
    };
  };

  it("answers the oldest message that is still open, never a closed one", () => {
    // The oldest message was closed without a reply: answering it would break the status constraint.
    const history = [entry(12, "open"), entry(3, "closed"), entry(9, "open"), entry(5, "closed")];
    expect(answerOldestOpen(history)).toBe(true);
    expect(history.map((h) => h.state.status)).toEqual(["open", "closed", "answered", "closed"]);
    expect(history.map((h) => h.state.answered)).toEqual([0, 0, 1, 0]);
  });

  it("does nothing when every message is closed", () => {
    const history = [entry(3, "closed"), entry(5, "closed")];
    expect(answerOldestOpen(history)).toBe(false);
    expect(history.every((h) => h.state.status === "closed")).toBe(true);
  });

  it("no seeded message is both answered and closed", async () => {
    for (const seed of [1, 2, 3, 7, 42]) {
      const rows = buildSeedRows("00000000-0000-4000-8000-000000000000", { asOf: "2026-11-20", seed });
      for (const m of rows.support_messages) {
        const closed = m.closed_at != null || m.closed_by != null;
        const answered = m.answered_at != null || m.answered_by != null;
        expect(
          m.status === "answered"
            ? !closed && answered
            : m.status === "closed"
              ? closed && !answered
              : !closed && !answered,
        ).toBe(true);
      }
      expect(rows.support_replies.length).toBeGreaterThan(0);
    }
  });
});
