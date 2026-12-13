/**
 * D19 experiments: deterministic assignment, traffic allocation and the kill switch, exposures and
 * conversions counted once per unit, the storefront checkout as the conversion event (D3, D13),
 * the readout, and the seeded demo experiment.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  assignVariant,
  defineExperiment,
  DEMO_VISITORS,
  exposeUnit,
  getExperiment,
  getExperimentReadout,
  listStorefrontProducts,
  placeStorefrontOrder,
  PRICING_EXPERIMENT,
  seedStore,
  setExperimentSettings,
  simulateExperimentTraffic,
  validateVariants,
  type ExperimentDef,
} from "../src/index.js";
import { AS_OF, NOW } from "./helpers.js";

let t: TestDb;
let storeId: string;
let otherStoreId: string;
const ctx = () => ({ db: t.db, storeId, now: NOW });
const wctx = (key: string) => ({ ...ctx(), idempotencyKey: key });

const half: ExperimentDef = {
  key: "pricing-page-layout",
  status: "running",
  trafficPercent: 100,
  variants: [
    { key: "cards", name: "Font cards", weight: 50 },
    { key: "comparison", name: "Comparison table", weight: 50 },
  ],
};
const units = (n: number, prefix = "u") => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF }));
  ({ storeId: otherStoreId } = await seedStore(t.db, { asOf: AS_OF, seed: 2, name: "Other store" }));
  await defineExperiment({ ...ctx(), now: new Date(NOW.getTime() - 86_400_000) }, PRICING_EXPERIMENT);
});
afterAll(async () => {
  await t.drop();
});

describe("assignVariant", () => {
  it("is deterministic: the same unit always gets the same variant", () => {
    for (const u of units(200)) {
      const first = assignVariant(half, u);
      for (let i = 0; i < 3; i++) expect(assignVariant({ ...half }, u)).toEqual(first);
    }
  });

  it("depends on the experiment key, so experiments are independent", () => {
    const other = { ...half, key: "checkout-steps" };
    const same = units(2000).filter((u) => assignVariant(half, u).variant === assignVariant(other, u).variant);
    expect(same.length).toBeGreaterThan(850);
    expect(same.length).toBeLessThan(1150);
  });

  it("splits by the weights (within 3 standard deviations)", () => {
    const n = 20_000;
    const count = (exp: ExperimentDef, key: string) =>
      units(n).filter((u) => assignVariant(exp, u).variant === key).length;
    // 50/50: sd = sqrt(n * 0.25) ≈ 71
    expect(Math.abs(count(half, "comparison") - n / 2)).toBeLessThan(3 * 71);
    // 20/80: sd = sqrt(n * 0.16) ≈ 57
    const skew: ExperimentDef = {
      ...half,
      variants: [
        { key: "a", name: "A", weight: 20 },
        { key: "b", name: "B", weight: 80 },
      ],
    };
    expect(Math.abs(count(skew, "a") - n * 0.2)).toBeLessThan(3 * 57);
    // Three ways
    const three: ExperimentDef = {
      ...half,
      variants: [
        { key: "a", name: "A", weight: 34 },
        { key: "b", name: "B", weight: 33 },
        { key: "c", name: "C", weight: 33 },
      ],
    };
    for (const [k, w] of [
      ["a", 0.34],
      ["b", 0.33],
      ["c", 0.33],
    ] as const) {
      expect(Math.abs(count(three, k) - n * w)).toBeLessThan(3 * Math.sqrt(n * w * (1 - w)));
    }
  });

  it("allocates the traffic share, and raising it keeps everyone already in on the same variant", () => {
    const n = 20_000;
    const at = (p: number) => ({ ...half, trafficPercent: p });
    const inAt30 = units(n).filter((u) => assignVariant(at(30), u).inExperiment);
    expect(Math.abs(inAt30.length - n * 0.3)).toBeLessThan(3 * Math.sqrt(n * 0.21));
    for (const u of inAt30) {
      const before = assignVariant(at(30), u);
      const after = assignVariant(at(60), u);
      expect(after.inExperiment).toBe(true);
      expect(after.variant).toBe(before.variant);
    }
    expect(units(500).every((u) => !assignVariant(at(0), u).inExperiment)).toBe(true);
    const out = units(n).find((u) => !assignVariant(at(30), u).inExperiment)!;
    expect(assignVariant(at(30), out)).toEqual({ variant: "cards", inExperiment: false, reason: "not_in_traffic" });
  });

  it("the kill switch shows everyone the control", () => {
    const stopped = { ...half, status: "stopped" as const };
    for (const u of units(300)) {
      expect(assignVariant(stopped, u)).toEqual({ variant: "cards", inExperiment: false, reason: "stopped" });
    }
  });

  it("validates variants", () => {
    const v = (weights: number[], keys = ["a", "b", "c", "d", "e", "f"]) =>
      weights.map((w, i) => ({ key: keys[i]!, name: keys[i]!, weight: w }));
    expect(() => validateVariants(v([100]))).toThrow(/2 to 5/);
    expect(() => validateVariants(v([50, 40]))).toThrow(/sum to 100/);
    expect(() => validateVariants(v([50, 50], ["a", "a"]))).toThrow(/twice/);
    expect(() => validateVariants(v([50, 50], ["A", "b"]))).toThrow(/lower-case/);
    expect(() => validateVariants(v([99.5, 0.5]))).toThrow(/whole numbers/);
    expect(validateVariants(v([50, 50]))).toHaveLength(2);
  });
});

async function exposureRows(unitId: string) {
  return t.db.selectFrom("experiment_exposures").selectAll().where("unit_id", "=", unitId).execute();
}
async function conversionRows(unitId: string) {
  return t.db.selectFrom("experiment_conversions").selectAll().where("unit_id", "=", unitId).execute();
}

describe("exposures", () => {
  it("are recorded once per unit, with the variant the unit was shown", async () => {
    const first = await exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-1" });
    const again = await exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-1" });
    await Promise.all([1, 2, 3].map(() => exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-1" })));
    const a = first[PRICING_EXPERIMENT.key]!;
    expect(a.firstExposure).toBe(true);
    expect(again[PRICING_EXPERIMENT.key]).toMatchObject({ variant: a.variant, firstExposure: false });
    const rows = await exposureRows("visitor-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.variant).toBe(a.variant);
    expect(a.variant).toBe(assignVariant(await getExperiment(ctx(), PRICING_EXPERIMENT.key), "visitor-1").variant);
  });

  it("concurrent first visits store one exposure", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-race" })),
    );
    expect(results.filter((r) => r[PRICING_EXPERIMENT.key]!.firstExposure)).toHaveLength(1);
    expect(new Set(results.map((r) => r[PRICING_EXPERIMENT.key]!.variant)).size).toBe(1);
    expect(await exposureRows("visitor-race")).toHaveLength(1);
  });

  it("only cover experiments on the surface rendered, and refuse bad unit ids", async () => {
    expect(await exposeUnit(ctx(), { surface: "checkout", unitId: "visitor-2" })).toEqual({});
    expect(await exposureRows("visitor-2")).toHaveLength(0);
    await expect(exposeUnit(ctx(), { surface: "pricing_page", unitId: "has space" })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(exposeUnit(ctx(), { surface: "pricing_page", unitId: "x".repeat(101) })).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("are sticky when the traffic share drops, and stop with the kill switch", async () => {
    await exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-3" });
    const kept = (await exposureRows("visitor-3"))[0]!.variant;
    await setExperimentSettings(ctx(), PRICING_EXPERIMENT.key, { trafficPercent: 0 });
    expect(
      (await exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-3" }))[PRICING_EXPERIMENT.key],
    ).toMatchObject({ variant: kept, inExperiment: true });
    const fresh = await exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-4" });
    expect(fresh[PRICING_EXPERIMENT.key]).toMatchObject({ variant: "cards", inExperiment: false });
    expect(await exposureRows("visitor-4")).toHaveLength(0);

    const stopped = await setExperimentSettings(ctx(), PRICING_EXPERIMENT.key, {
      status: "stopped",
      trafficPercent: 100,
    });
    expect(stopped.stoppedAt).toBe(NOW.toISOString());
    const s = await exposeUnit(ctx(), { surface: "pricing_page", unitId: "visitor-5" });
    expect(s[PRICING_EXPERIMENT.key]).toMatchObject({ variant: "cards", inExperiment: false, reason: "stopped" });
    expect(await exposureRows("visitor-5")).toHaveLength(0);

    const resumed = await setExperimentSettings(ctx(), PRICING_EXPERIMENT.key, { status: "running" });
    expect(resumed).toMatchObject({ status: "running", trafficPercent: 100, stoppedAt: null });
    await expect(setExperimentSettings(ctx(), PRICING_EXPERIMENT.key, { trafficPercent: 101 })).rejects.toMatchObject({
      code: "invalid",
    });
  });
});

describe("storefront checkout and conversions", () => {
  const buy = (unitId: string, key: string, sku = "FS-DSK", email = `${unitId}@example.com`) =>
    placeStorefrontOrder(wctx(key), { sku, customerName: "Sample Buyer", customerEmail: email, unitId });

  it("lists the catalog in integer cents", async () => {
    const products = await listStorefrontProducts(ctx());
    expect(products).toHaveLength(9);
    for (const p of products) expect(Number.isSafeInteger(p.priceCents)).toBe(true);
  });

  it("places a real order and counts one conversion per unit, on the exposed variant", async () => {
    await exposeUnit(ctx(), { surface: "pricing_page", unitId: "buyer-1" });
    const variant = (await exposureRows("buyer-1"))[0]!.variant;
    const first = await buy("buyer-1", "co-1");
    expect(first.countedIn).toEqual([PRICING_EXPERIMENT.key]);
    expect(first.totalCents).toBe(12000);
    expect(first.licenseKey).toMatch(/^FMT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const second = await buy("buyer-1", "co-2", "FS-WEB");
    expect(second.orderNumber).toBe(first.orderNumber + 1);
    expect(second.subscriptionId).not.toBeNull();
    expect(second.countedIn).toEqual([]);
    const conv = await conversionRows("buyer-1");
    expect(conv).toHaveLength(1);
    expect(conv[0]).toMatchObject({ variant, order_id: first.orderId, value_cents: 12000, simulated: false });

    const order = await t.db.selectFrom("orders").selectAll().where("id", "=", first.orderId).executeTakeFirstOrThrow();
    expect(order).toMatchObject({ store_id: storeId, total_cents: 12000 });
    const pay = await t.db.selectFrom("payments").selectAll().where("order_id", "=", first.orderId).execute();
    expect(pay.map((p) => p.amount_cents)).toEqual([12000]);
  });

  it("replays an idempotency key without a second order (D3)", async () => {
    await exposeUnit(ctx(), { surface: "pricing_page", unitId: "buyer-2" });
    const a = await buy("buyer-2", "co-replay");
    const b = await buy("buyer-2", "co-replay");
    expect(b).toEqual(a);
    await expect(buy("buyer-2", "co-replay", "TW-DSK")).rejects.toMatchObject({ code: "conflict" });
    const n = await t.db
      .selectFrom("orders")
      .select("id")
      .where(
        "customer_id",
        "=",
        (
          await t.db
            .selectFrom("customers")
            .select("id")
            .where("email", "=", "buyer-2@example.com")
            .executeTakeFirstOrThrow()
        ).id,
      )
      .execute();
    expect(n).toHaveLength(1);
  });

  it("doesn't count units that never saw the experiment, or orders after the kill switch", async () => {
    const r = await buy("never-exposed", "co-3");
    expect(r.countedIn).toEqual([]);
    expect(await conversionRows("never-exposed")).toHaveLength(0);

    await exposeUnit(ctx(), { surface: "pricing_page", unitId: "buyer-3" });
    await setExperimentSettings(ctx(), PRICING_EXPERIMENT.key, { status: "stopped" });
    expect((await buy("buyer-3", "co-4")).countedIn).toEqual([]);
    await setExperimentSettings(ctx(), PRICING_EXPERIMENT.key, { status: "running" });
  });

  it("refuses bad input and products from another store (D13)", async () => {
    await expect(buy("buyer-4", "co-5", "NOPE")).rejects.toMatchObject({ code: "not_found" });
    await expect(buy("buyer-4", "co-6", "FS-DSK", "not-an-email")).rejects.toMatchObject({ code: "invalid" });
    await expect(buy("bad unit", "co-7")).rejects.toMatchObject({ code: "invalid" });
    await expect(
      getExperiment({ db: t.db, storeId: otherStoreId, now: NOW }, PRICING_EXPERIMENT.key),
    ).rejects.toMatchObject({ code: "not_found" });
    // Another store's visitor with the same unit id converts nowhere here.
    const other = await placeStorefrontOrder(
      { db: t.db, storeId: otherStoreId, now: NOW, idempotencyKey: "co-8" },
      { sku: "FS-DSK", customerName: "X", customerEmail: "x@example.com", unitId: "buyer-1" },
    );
    expect(other.countedIn).toEqual([]);
  });
});

describe("readout", () => {
  it("counts exactly the stored rows and says when there isn't enough data", async () => {
    const r = await getExperimentReadout(ctx(), PRICING_EXPERIMENT.key);
    const exposures = await t.db
      .selectFrom("experiment_exposures")
      .select(["variant"])
      .where("store_id", "=", storeId)
      .execute();
    const conversions = await t.db
      .selectFrom("experiment_conversions")
      .select(["variant", "value_cents"])
      .where("store_id", "=", storeId)
      .execute();
    for (const v of r.variants) {
      expect(v.exposures).toBe(exposures.filter((e) => e.variant === v.key).length);
      expect(v.conversions).toBe(conversions.filter((c) => c.variant === v.key).length);
      expect(v.revenueCents).toBe(
        conversions.filter((c) => c.variant === v.key).reduce((s, c) => s + c.value_cents, 0),
      );
    }
    expect(r.comparisons[0]!.verdict).toBe("not_enough_data");
    expect(r.headline).toBe("Not enough data yet.");
  });

  it("reads simulated traffic: rates near the true ones, no SRM, a verdict", async () => {
    const sim = await simulateExperimentTraffic(t.db, storeId, PRICING_EXPERIMENT.key, {
      visitors: 20_000,
      days: 14,
      end: NOW,
      rates: { cards: 0.03, comparison: 0.045 },
      seed: 3,
    });
    expect(sim.exposed).toBe(20_000);
    const r = await getExperimentReadout(ctx(), PRICING_EXPERIMENT.key);
    expect(r.totals.simulatedExposures).toBe(20_000);
    expect(r.srm!.mismatch).toBe(false);
    expect(r.variants[0]!.conversionRate!).toBeGreaterThan(0.024);
    expect(r.variants[0]!.conversionRate!).toBeLessThan(0.036);
    expect(r.comparisons[0]!.verdict).toBe("better");
    expect(r.comparisons[0]!.summary).toMatch(
      /^Comparison table: \+\d\.\d\d pts \(\+\d+\.\d%\) against Font cards, 95% CI \+/,
    );
    expect(r.headline).toMatch(/converts better than Font cards/);
    // Simulated rows never make orders.
    const simOrders = await t.db
      .selectFrom("experiment_conversions")
      .select("order_id")
      .where("simulated", "=", true)
      .where("order_id", "is not", null)
      .execute();
    expect(simOrders).toHaveLength(0);
    // Running it again adds visitors rather than repeating them.
    await simulateExperimentTraffic(t.db, storeId, PRICING_EXPERIMENT.key, {
      visitors: 10,
      days: 1,
      end: NOW,
      rates: {},
      seed: 3,
    });
    expect((await getExperimentReadout(ctx(), PRICING_EXPERIMENT.key)).totals.simulatedExposures).toBe(20_010);
  });

  it("says 'not significant yet' when the interval includes zero", async () => {
    const c = { db: t.db, storeId: otherStoreId, now: NOW };
    await defineExperiment(c, PRICING_EXPERIMENT);
    await simulateExperimentTraffic(t.db, otherStoreId, PRICING_EXPERIMENT.key, {
      visitors: 4000,
      days: 7,
      end: NOW,
      rates: { cards: 0.04, comparison: 0.04 },
      seed: 11,
    });
    const r = await getExperimentReadout(c, PRICING_EXPERIMENT.key);
    expect(r.comparisons[0]!.verdict).toBe("not_significant");
    expect(r.comparisons[0]!.summary).toMatch(/Not significant yet/);
    expect(r.headline).toMatch(/^Not significant yet/);
  });

  it("flags a sample ratio mismatch above everything else", async () => {
    const exp = await getExperiment({ db: t.db, storeId: otherStoreId, now: NOW }, PRICING_EXPERIMENT.key);
    // A broken split: 600 extra exposures on one side only (e.g. a redirect that drops the other).
    await t.db
      .insertInto("experiment_exposures")
      .values(
        units(600, "skew").map((u) => ({
          store_id: otherStoreId,
          experiment_id: exp.id,
          unit_id: u,
          variant: "cards",
          exposed_at: NOW,
        })),
      )
      .execute();
    const r = await getExperimentReadout({ db: t.db, storeId: otherStoreId, now: NOW }, PRICING_EXPERIMENT.key);
    expect(r.srm!.mismatch).toBe(true);
    expect(r.headline).toMatch(/^Sample ratio mismatch/);
  });
});

describe("seeded demo experiment", () => {
  it("is deterministic and leaves orders alone", async () => {
    const a = await seedStore(t.db, { asOf: AS_OF, experiment: true });
    const b = await seedStore(t.db, { asOf: AS_OF, experiment: true });
    const ra = await getExperimentReadout({ db: t.db, storeId: a.storeId, now: NOW }, PRICING_EXPERIMENT.key);
    const rb = await getExperimentReadout({ db: t.db, storeId: b.storeId, now: NOW }, PRICING_EXPERIMENT.key);
    expect(ra.variants).toEqual(rb.variants);
    expect(ra.totals.exposures).toBe(DEMO_VISITORS);
    expect(ra.totals.simulatedExposures).toBe(DEMO_VISITORS);
    expect(ra.srm!.mismatch).toBe(false);
    expect(ra.comparisons[0]!.verdict).toBe("better");
    // Seeded on another day (another weekday pattern), the same visitors convert the same way.
    const later = await seedStore(t.db, { asOf: "2027-03-14", experiment: true });
    const rl = await getExperimentReadout({ db: t.db, storeId: later.storeId, now: NOW }, PRICING_EXPERIMENT.key);
    expect(rl.variants).toEqual(ra.variants);
    const c = await seedStore(t.db, { asOf: AS_OF });
    const orders = async (id: string) =>
      (await t.db.selectFrom("orders").select("id").where("store_id", "=", id).execute()).length;
    expect(await orders(a.storeId)).toBe(await orders(c.storeId));
    // A store seeded without the option has no experiment.
    await expect(
      getExperiment({ db: t.db, storeId: c.storeId, now: NOW }, PRICING_EXPERIMENT.key),
    ).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
