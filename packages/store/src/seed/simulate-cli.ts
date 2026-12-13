/**
 * npm run experiments:simulate -- --store <storeId> [--visitors 4000] [--days 14]
 *   [--rates cards=0.03,comparison=0.038] [--experiment pricing-page-layout] [--seed 7]
 *
 * Adds simulated visitors to an experiment in an existing store (DATABASE_URL, default
 * postgres://localhost:5434/deskhand), creating the demo's pricing-page experiment first if the
 * store doesn't have it. Prints the readout's headline afterwards. Simulated rows are marked as
 * such and never create orders (seed/experiments.ts, docs/EXPERIMENTS.md).
 */
import { parseArgs } from "node:util";
import { createDb, createPool } from "../database.js";
import { StoreError } from "../errors.js";
import { DAY_MS } from "../services/context.js";
import { formatDecimal } from "../services/experiment-stats.js";
import { defineExperiment, getExperiment, getExperimentReadout } from "../services/experiments.js";
import { DEMO_DAYS, DEMO_RATES, PRICING_EXPERIMENT, simulateExperimentTraffic } from "./experiments.js";

const { values } = parseArgs({
  options: {
    store: { type: "string" },
    visitors: { type: "string", default: "4000" },
    days: { type: "string", default: String(DEMO_DAYS) },
    rates: { type: "string" },
    experiment: { type: "string", default: PRICING_EXPERIMENT.key },
    seed: { type: "string" },
  },
});

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

if (!values.store) fail("--store <storeId> is required (npm run db:seed prints one)");
const visitors = Number.parseInt(values.visitors!, 10);
const days = Number.parseInt(values.days!, 10);
if (!(visitors > 0 && visitors <= 1_000_000)) fail("--visitors must be 1 to 1,000,000");
if (!(days > 0 && days <= 365)) fail("--days must be 1 to 365");
let rates = DEMO_RATES;
if (values.rates) {
  rates = {};
  for (const part of values.rates.split(",")) {
    const [k, v] = part.split("=");
    const r = Number(v);
    if (!k || !(r >= 0 && r <= 1)) fail(`--rates: "${part}" should look like cards=0.03`);
    rates[k] = r;
  }
}

const url = process.env.DATABASE_URL ?? "postgres://localhost:5434/deskhand";
const pool = createPool(url, 2);
const db = createDb(pool);
const storeId = values.store;
const now = new Date();
try {
  const ctx = { db, storeId, now };
  try {
    await getExperiment(ctx, values.experiment!);
  } catch (err) {
    if (!(err instanceof StoreError && err.code === "not_found") || values.experiment !== PRICING_EXPERIMENT.key)
      throw err;
    await defineExperiment({ ...ctx, now: new Date(now.getTime() - days * DAY_MS) }, PRICING_EXPERIMENT);
    console.log(`created experiment ${PRICING_EXPERIMENT.key}`);
  }
  const r = await simulateExperimentTraffic(db, storeId, values.experiment!, {
    visitors,
    days,
    end: now,
    rates,
    ...(values.seed ? { seed: Number.parseInt(values.seed, 10) } : { seed: Date.now() % 2 ** 31 }),
  });
  console.log(`${r.visitors} visitors, ${r.exposed} exposed, ${r.converted} converted`);
  const readout = await getExperimentReadout(ctx, values.experiment!);
  for (const v of readout.variants) {
    console.log(`  ${v.name}: ${v.conversions} / ${v.exposures} = ${formatDecimal((v.conversionRate ?? 0) * 100, 2)}%`);
  }
  for (const c of readout.comparisons) console.log(`  ${c.summary}`);
  console.log(readout.headline);
} finally {
  await pool.end();
}
