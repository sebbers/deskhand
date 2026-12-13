/**
 * D19 over HTTP: a new demo store has the pricing-page experiment with simulated traffic; a
 * storefront visit records one exposure; a checkout places a real order and counts one conversion;
 * the kill switch and traffic share are staff settings; everything is scoped to the session's store
 * (D13).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { demo, setup, type Harness } from "./helpers.js";

let h: Harness;
let a: { cookie: string; storeId: string };
let b: { cookie: string; storeId: string };

beforeAll(async () => {
  h = await setup();
  a = await demo(h.app, "draft_only");
  b = await demo(h.app, "draft_only");
});
afterAll(async () => {
  await h.close();
});

const get = (cookie: string, url: string) => h.app.inject({ method: "GET", url, headers: { cookie } });
const post = (cookie: string, url: string, body: unknown = {}) =>
  h.app.inject({ method: "POST", url, headers: { cookie }, payload: body as object });

interface Readout {
  experiment: { key: string; status: string; trafficPercent: number };
  variants: { key: string; exposures: number; conversions: number; simulatedExposures: number }[];
  comparisons: { verdict: string; summary: string }[];
  srm: { mismatch: boolean } | null;
  totals: { exposures: number; conversions: number; simulatedExposures: number };
  headline: string;
}
const KEY = "pricing-page-layout";

describe("experiments API", () => {
  it("a new demo store has the experiment with a readout", async () => {
    const res = await get(a.cookie, "/api/experiments");
    expect(res.statusCode).toBe(200);
    const { items } = res.json<{ items: Readout[] }>();
    expect(items).toHaveLength(1);
    const r = items[0]!;
    expect(r.experiment).toMatchObject({ key: KEY, status: "running", trafficPercent: 100 });
    expect(r.totals.exposures).toBe(8000);
    expect(r.totals.simulatedExposures).toBe(8000);
    expect(r.srm!.mismatch).toBe(false);
    expect(r.comparisons[0]!.summary).toMatch(/95% CI/);
  });

  it("a visit records one exposure, and a checkout one conversion on that variant", async () => {
    const before = (await get(a.cookie, `/api/experiments/${KEY}`)).json<Readout>();
    const visit = await post(a.cookie, "/api/storefront/visit", { unitId: "web-visitor-1", surface: "pricing_page" });
    expect(visit.statusCode).toBe(200);
    const v = visit.json<{
      products: { sku: string; priceCents: number }[];
      assignments: Record<string, { variant: string; inExperiment: boolean; firstExposure: boolean }>;
    }>();
    expect(v.products.length).toBe(9);
    const variant = v.assignments[KEY]!.variant;
    expect(v.assignments[KEY]).toMatchObject({ inExperiment: true, firstExposure: true });
    const again = await post(a.cookie, "/api/storefront/visit", { unitId: "web-visitor-1", surface: "pricing_page" });
    expect(again.json<typeof v>().assignments[KEY]).toMatchObject({ variant, firstExposure: false });

    const buy = (key: string) =>
      post(a.cookie, "/api/storefront/checkout", {
        unitId: "web-visitor-1",
        sku: "QM-DSK",
        customerName: "Sample Buyer",
        customerEmail: "sample.buyer@example.com",
        idempotencyKey: key,
      });
    const order = await buy("checkout-1");
    expect(order.statusCode).toBe(201);
    const o = order.json<{ orderNumber: number; totalCents: number; countedIn: string[] }>();
    expect(o).toMatchObject({ totalCents: 4800, countedIn: [KEY] });
    expect((await buy("checkout-1")).json()).toEqual(o); // D3 replay
    expect((await buy("checkout-2")).json<{ countedIn: string[] }>().countedIn).toEqual([]); // second order, same visitor

    // The order is a real order in this store.
    expect((await get(a.cookie, `/api/orders/${o.orderNumber}`)).statusCode).toBe(200);
    expect((await get(b.cookie, `/api/orders/${o.orderNumber}`)).statusCode).toBe(404);

    const after = (await get(a.cookie, `/api/experiments/${KEY}`)).json<Readout>();
    const delta = (r: Readout, k: string, f: "exposures" | "conversions") => r.variants.find((x) => x.key === k)![f];
    expect(delta(after, variant, "exposures") - delta(before, variant, "exposures")).toBe(1);
    expect(delta(after, variant, "conversions") - delta(before, variant, "conversions")).toBe(1);
    expect(after.totals.conversions - before.totals.conversions).toBe(1);

    // The other store saw none of it (D13).
    const other = (await get(b.cookie, `/api/experiments/${KEY}`)).json<Readout>();
    expect(other.totals.exposures).toBe(8000);
  });

  it("the kill switch and the traffic share are staff settings", async () => {
    const stop = await post(a.cookie, `/api/experiments/${KEY}/settings`, { status: "stopped" });
    expect(stop.statusCode).toBe(200);
    expect(stop.json<Readout>().experiment.status).toBe("stopped");
    const visit = await post(a.cookie, "/api/storefront/visit", { unitId: "web-visitor-2", surface: "pricing_page" });
    expect(visit.json<{ assignments: Record<string, unknown> }>().assignments[KEY]).toMatchObject({
      variant: "cards",
      inExperiment: false,
      reason: "stopped",
    });
    const run = await post(a.cookie, `/api/experiments/${KEY}/settings`, { status: "running", trafficPercent: 40 });
    expect(run.json<Readout>().experiment).toMatchObject({ status: "running", trafficPercent: 40 });

    expect((await post(a.cookie, `/api/experiments/${KEY}/settings`, {})).statusCode).toBe(400);
    expect((await post(a.cookie, `/api/experiments/${KEY}/settings`, { trafficPercent: 150 })).statusCode).toBe(400);
    expect((await post(a.cookie, "/api/experiments/nope/settings", { status: "stopped" })).statusCode).toBe(404);
    expect((await get(a.cookie, "/api/experiments/BAD KEY")).statusCode).toBe(400);
  });

  it("refuses bad input and requires a session", async () => {
    expect((await post(a.cookie, "/api/storefront/visit", { unitId: "a b", surface: "pricing_page" })).statusCode).toBe(
      400,
    );
    expect((await post(a.cookie, "/api/storefront/visit", { unitId: "ok", surface: "elsewhere" })).statusCode).toBe(
      400,
    );
    const badEmail = await post(a.cookie, "/api/storefront/checkout", {
      unitId: "ok",
      sku: "QM-DSK",
      customerName: "X",
      customerEmail: "nope",
      idempotencyKey: "k-bad",
    });
    expect(badEmail.statusCode).toBe(400);
    expect((await h.app.inject({ method: "GET", url: "/api/experiments" })).statusCode).toBe(401);
  });
});
