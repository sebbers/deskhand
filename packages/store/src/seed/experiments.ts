/**
 * The demo's experiment (D19) and simulated traffic for it, so the readout has numbers to show.
 *
 * Simulated visitors go through the real assignment function (assignVariant), so the split, the
 * traffic share and the sample-ratio check behave exactly as with real visitors. Each one is
 * exposed at a time drawn over the experiment's days (quieter at night and at weekends), converts
 * with its variant's rate, and if it converts, does so within three days at the price of a
 * product picked from the catalog. Rows are marked `simulated` and have no order row, so the
 * store's orders, refunds and eval fixtures are untouched; the readout says how many are simulated.
 * Deterministic: the same seed, visitors and start give the same rows. docs/EXPERIMENTS.md.
 */
import type { Insertable } from "kysely";
import type { Database } from "../database.js";
import { notFound } from "../errors.js";
import type { DB } from "../types.js";
import { DAY_MS } from "../services/context.js";
import { assignVariant, defineExperiment, getExperiment, type DefineExperimentInput } from "../services/experiments.js";
import { mulberry32 } from "./index.js";

export const PRICING_EXPERIMENT: DefineExperimentInput = {
  key: "pricing-page-layout",
  name: "Pricing page: font cards or comparison table",
  description:
    "Does a comparison table, with the three-seat family marked as the pick for teams, sell more than one card per font? Conversion is a completed order.",
  surface: "pricing_page",
  trafficPercent: 100,
  variants: [
    { key: "cards", name: "Font cards", weight: 50 },
    { key: "comparison", name: "Comparison table", weight: 50 },
  ],
};

/** The true conversion rates the demo's simulated visitors follow. */
export const DEMO_RATES: Record<string, number> = { cards: 0.03, comparison: 0.038 };
export const DEMO_VISITORS = 8000;
export const DEMO_DAYS = 14;
/**
 * The simulation seed for demo stores. Every seed is a fair draw from the same true rates; across
 * seeds 1-12 the observed lift ran from +0.6 to +1.5 points and one in twelve fell short of
 * significance. This one lands at about +1 point with p near 0.01, so a few orders a visitor
 * places by hand don't flip the verdict. The result is the same whatever day the store is seeded.
 */
export const DEMO_SEED = 8;

export interface SimulateOptions {
  visitors: number;
  /** Visitors arrive over the `days` days before `end`. */
  days: number;
  end: Date;
  /** Conversion rate per variant key; a variant left out converts at the first listed rate. */
  rates: Record<string, number>;
  seed?: number;
}

const CHUNK = 1000;

/**
 * Adds `visitors` simulated visitors to an experiment. Unit ids continue after the simulated
 * visitors already there, so running it twice adds more traffic rather than repeating it.
 */
export async function simulateExperimentTraffic(
  db: Database,
  storeId: string,
  experimentKey: string,
  opts: SimulateOptions,
): Promise<{ visitors: number; exposed: number; converted: number }> {
  const exp = await getExperiment({ db, storeId, now: opts.end }, experimentKey);
  // Two streams: arrival times depend on the calendar (nights and weekends are thinned), so they
  // draw from their own generator; conversions and order values then come out the same whatever
  // day the store is seeded.
  const rnd = mulberry32(opts.seed ?? 1);
  const clock = mulberry32(((opts.seed ?? 1) ^ 0x5bd1e995) >>> 0);
  const prices = (await db.selectFrom("products").select("price_cents").where("store_id", "=", storeId).execute()).map(
    (p) => p.price_cents,
  );
  if (prices.length === 0) throw notFound("products");
  const done = await db
    .selectFrom("experiment_exposures")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("store_id", "=", storeId)
    .where("experiment_id", "=", exp.id)
    .where("simulated", "=", true)
    .executeTakeFirstOrThrow();
  const offset = Number(done.n);
  const firstRate = Object.values(opts.rates)[0] ?? 0;
  const startMs = Math.max(opts.end.getTime() - opts.days * DAY_MS, Date.parse(exp.startedAt));
  const spanMs = opts.end.getTime() - startMs;

  // Arrival time: uniform over the span, thinned at night (UTC) and at weekends.
  const arrival = () => {
    for (;;) {
      const t = startMs + clock() * spanMs;
      const d = new Date(t);
      const hour = d.getUTCHours();
      const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
      const keep = (hour >= 7 && hour <= 22 ? 1 : 0.35) * (weekend ? 0.7 : 1);
      if (clock() < keep) return t;
    }
  };

  const exposures: Insertable<DB["experiment_exposures"]>[] = [];
  const conversions: Insertable<DB["experiment_conversions"]>[] = [];
  for (let i = 0; i < opts.visitors; i++) {
    const unitId = `sim-${offset + i + 1}`;
    const a = assignVariant(exp, unitId);
    const t = arrival();
    if (!a.inExperiment) continue;
    exposures.push({
      store_id: storeId,
      experiment_id: exp.id,
      unit_id: unitId,
      variant: a.variant,
      exposed_at: new Date(t),
      simulated: true,
    });
    const rate = opts.rates[a.variant] ?? firstRate;
    if (rnd() < rate) {
      // Most buy in the same visit; some come back within three days.
      const delay = rnd() < 0.7 ? rnd() * 30 * 60_000 : rnd() * 3 * DAY_MS;
      conversions.push({
        store_id: storeId,
        experiment_id: exp.id,
        unit_id: unitId,
        variant: a.variant,
        order_id: null,
        value_cents: prices[Math.floor(rnd() * prices.length)]!,
        converted_at: new Date(Math.min(t + delay, opts.end.getTime())),
        simulated: true,
      });
    }
  }
  for (let i = 0; i < exposures.length; i += CHUNK) {
    await db
      .insertInto("experiment_exposures")
      .values(exposures.slice(i, i + CHUNK))
      .execute();
  }
  for (let i = 0; i < conversions.length; i += CHUNK) {
    await db
      .insertInto("experiment_conversions")
      .values(conversions.slice(i, i + CHUNK))
      .execute();
  }
  return { visitors: opts.visitors, exposed: exposures.length, converted: conversions.length };
}

/** The demo's pricing-page experiment, started `DEMO_DAYS` before `end`, with simulated traffic. */
export async function seedDemoExperiment(
  db: Database,
  storeId: string,
  end: Date,
  visitors = DEMO_VISITORS,
): Promise<void> {
  const startedAt = new Date(end.getTime() - DEMO_DAYS * DAY_MS);
  await defineExperiment({ db, storeId, now: startedAt }, PRICING_EXPERIMENT);
  if (visitors > 0) {
    await simulateExperimentTraffic(db, storeId, PRICING_EXPERIMENT.key, {
      visitors,
      days: DEMO_DAYS,
      end,
      rates: DEMO_RATES,
      seed: DEMO_SEED,
    });
  }
}
