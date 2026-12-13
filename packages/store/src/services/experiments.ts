/**
 * Experiments (D19): which variant a storefront visitor sees, the exposures and conversions that
 * are counted, and the readout staff see. docs/EXPERIMENTS.md explains the design.
 *
 * - Assignment is a pure function of (experiment key, unit id): sha256, so the same visitor gets
 *   the same variant on every request and every server, with nothing stored to decide it. Two
 *   separate hashes decide "takes part" (traffic allocation) and "which variant", so raising the
 *   traffic share adds new units without moving anyone already in.
 * - A unit's first exposure is stored once (primary key) and is sticky: if the traffic share is
 *   lowered later, units already in keep their variant. Stopping an experiment (the kill switch)
 *   shows everyone the control and records nothing new, so the readout freezes.
 * - A conversion is a completed order by an exposed unit, counted once per unit and credited to
 *   the variant on its exposure row.
 *
 * Every query is scoped by ctx.storeId (D13). Tests: packages/store/test/experiments.test.ts.
 */
import { createHash } from "node:crypto";
import { sql, type Transaction } from "kysely";
import type { Database } from "../database.js";
import { notFound } from "../errors.js";
import type { DB, ExperimentStatus } from "../types.js";
import { invalid, requireText, type StoreCtx } from "./context.js";
import {
  compareProportions,
  formatDecimal,
  sampleRatioMismatch,
  type ProportionComparison,
  type SrmCheck,
} from "./experiment-stats.js";

export interface Variant {
  key: string;
  name: string;
  /** Integer share of participating units; the weights of an experiment sum to 100. */
  weight: number;
}

export interface ExperimentDef {
  key: string;
  status: ExperimentStatus;
  trafficPercent: number;
  /** The first variant is the control. */
  variants: Variant[];
}

export interface Experiment extends ExperimentDef {
  id: string;
  name: string;
  description: string;
  surface: string;
  startedAt: string;
  stoppedAt: string | null;
}

export interface Assignment {
  variant: string;
  /** False when the unit sees the control without taking part (stopped, or outside the traffic share). */
  inExperiment: boolean;
  reason: "assigned" | "not_in_traffic" | "stopped";
}

const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UNIT = /^[A-Za-z0-9_-]{1,100}$/;

/** A storefront visitor id: 1-100 letters, digits, "-" or "_". */
export const isUnitId = (s: unknown): s is string => typeof s === "string" && UNIT.test(s);

/** A uniform number in [0, 1) from sha256 of the parts joined by ":". */
export function unitHash(...parts: string[]): number {
  const h = createHash("sha256").update(parts.join(":")).digest();
  return h.readUInt32BE(0) / 2 ** 32;
}

/** D19: deterministic assignment. Same experiment settings + same unit id = same answer. */
export function assignVariant(exp: ExperimentDef, unitId: string): Assignment {
  const control = exp.variants[0]!.key;
  if (exp.status === "stopped") return { variant: control, inExperiment: false, reason: "stopped" };
  if (unitHash(exp.key, "traffic", unitId) * 100 >= exp.trafficPercent) {
    return { variant: control, inExperiment: false, reason: "not_in_traffic" };
  }
  const total = exp.variants.reduce((s, v) => s + v.weight, 0);
  const r = unitHash(exp.key, "variant", unitId) * total;
  let acc = 0;
  for (const v of exp.variants) {
    acc += v.weight;
    if (r < acc) return { variant: v.key, inExperiment: true, reason: "assigned" };
  }
  return { variant: exp.variants[exp.variants.length - 1]!.key, inExperiment: true, reason: "assigned" };
}

export function validateVariants(variants: Variant[]): Variant[] {
  if (!Array.isArray(variants) || variants.length < 2 || variants.length > 5) {
    throw invalid("an experiment has 2 to 5 variants");
  }
  const keys = new Set<string>();
  for (const v of variants) {
    if (!KEY.test(v.key)) throw invalid(`variant key "${v.key}" must be lower-case letters, digits and dashes`);
    if (keys.has(v.key)) throw invalid(`variant key "${v.key}" is used twice`);
    keys.add(v.key);
    if (!Number.isInteger(v.weight) || v.weight < 1) throw invalid("variant weights are whole numbers of at least 1");
  }
  if (variants.reduce((s, v) => s + v.weight, 0) !== 100) throw invalid("variant weights must sum to 100");
  return variants.map((v) => ({ key: v.key, name: requireText(v.name, "variant name", 80), weight: v.weight }));
}

function validTraffic(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > 100) throw invalid("trafficPercent must be a whole number from 0 to 100");
  return n;
}

type Row = Awaited<ReturnType<typeof selectExperiments>>[number];

function selectExperiments(db: Database | Transaction<DB>, storeId: string) {
  return db
    .selectFrom("experiments")
    .select([
      "id",
      "key",
      "name",
      "description",
      "surface",
      "status",
      "traffic_percent",
      "variants",
      "started_at",
      "stopped_at",
    ])
    .where("store_id", "=", storeId)
    .orderBy("started_at", "desc")
    .orderBy("key")
    .execute();
}

const view = (r: Row): Experiment => ({
  id: r.id,
  key: r.key,
  name: r.name,
  description: r.description,
  surface: r.surface,
  status: r.status,
  trafficPercent: r.traffic_percent,
  variants: r.variants as Variant[],
  startedAt: r.started_at.toISOString(),
  stoppedAt: r.stopped_at ? r.stopped_at.toISOString() : null,
});

export interface DefineExperimentInput {
  key: string;
  name: string;
  description?: string;
  surface: string;
  trafficPercent: number;
  variants: Variant[];
}

/** Creates an experiment, running from ctx.now. A key already used in this store is `conflict`. */
export async function defineExperiment(ctx: StoreCtx, input: DefineExperimentInput): Promise<Experiment> {
  if (!KEY.test(input.key)) throw invalid("experiment key must be lower-case letters, digits and dashes");
  const variants = validateVariants(input.variants);
  const row = await ctx.db
    .insertInto("experiments")
    .values({
      store_id: ctx.storeId,
      key: input.key,
      name: requireText(input.name, "name", 120),
      description: (input.description ?? "").trim().slice(0, 1000),
      surface: requireText(input.surface, "surface", 60),
      status: "running",
      traffic_percent: validTraffic(input.trafficPercent),
      variants: JSON.stringify(variants),
      started_at: ctx.now,
    })
    .onConflict((oc) => oc.columns(["store_id", "key"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!row) throw invalid(`an experiment "${input.key}" already exists`);
  return getExperiment(ctx, input.key);
}

export async function listExperiments(ctx: StoreCtx): Promise<Experiment[]> {
  return (await selectExperiments(ctx.db, ctx.storeId)).map(view);
}

export async function getExperiment(ctx: StoreCtx, key: string): Promise<Experiment> {
  const found = (await selectExperiments(ctx.db, ctx.storeId)).find((r) => r.key === key);
  if (!found) throw notFound("experiment");
  return view(found);
}

/**
 * Staff settings: the kill switch (`status`) and the traffic share. A plain setting like the
 * agent level, so no idempotency key: setting the same value twice is the same state.
 */
export async function setExperimentSettings(
  ctx: StoreCtx,
  key: string,
  input: { status?: ExperimentStatus | null; trafficPercent?: number | null },
): Promise<Experiment> {
  const current = await getExperiment(ctx, key);
  const status = input.status ?? current.status;
  if (status !== "running" && status !== "stopped") throw invalid("status must be running or stopped");
  const traffic = input.trafficPercent == null ? current.trafficPercent : validTraffic(input.trafficPercent);
  await ctx.db
    .updateTable("experiments")
    .set({
      status,
      traffic_percent: traffic,
      stopped_at: status === "stopped" ? (current.stoppedAt ? new Date(current.stoppedAt) : ctx.now) : null,
    })
    .where("store_id", "=", ctx.storeId)
    .where("key", "=", key)
    .execute();
  return getExperiment(ctx, key);
}

export interface SurfaceAssignment extends Assignment {
  experiment: string;
  /** True when this call stored the unit's first exposure. */
  firstExposure: boolean;
}

/**
 * The storefront rendered `surface` for `unitId`: decides each experiment on that surface and
 * stores the unit's first exposure (D19). Returns what to render, keyed by experiment.
 */
export async function exposeUnit(
  ctx: StoreCtx,
  input: { surface: string; unitId: string },
): Promise<Record<string, SurfaceAssignment>> {
  if (!isUnitId(input.unitId)) throw invalid("unitId must be 1-100 letters, digits, '-' or '_'");
  const experiments = (await listExperiments(ctx)).filter((e) => e.surface === input.surface);
  const out: Record<string, SurfaceAssignment> = {};
  for (const exp of experiments) {
    if (exp.status === "stopped") {
      out[exp.key] = { experiment: exp.key, ...assignVariant(exp, input.unitId), firstExposure: false };
      continue;
    }
    // Sticky: a unit already exposed keeps its variant even if the traffic share changed since.
    const existing = await ctx.db
      .selectFrom("experiment_exposures")
      .select("variant")
      .where("store_id", "=", ctx.storeId)
      .where("experiment_id", "=", exp.id)
      .where("unit_id", "=", input.unitId)
      .executeTakeFirst();
    if (existing) {
      out[exp.key] = {
        experiment: exp.key,
        variant: existing.variant,
        inExperiment: true,
        reason: "assigned",
        firstExposure: false,
      };
      continue;
    }
    const a = assignVariant(exp, input.unitId);
    let firstExposure = false;
    let variant = a.variant;
    if (a.inExperiment) {
      const inserted = await ctx.db
        .insertInto("experiment_exposures")
        .values({
          store_id: ctx.storeId,
          experiment_id: exp.id,
          unit_id: input.unitId,
          variant: a.variant,
          exposed_at: ctx.now,
        })
        .onConflict((oc) => oc.columns(["experiment_id", "unit_id"]).doNothing())
        .returning("variant")
        .executeTakeFirst();
      firstExposure = !!inserted;
      if (!inserted) {
        // A concurrent request stored it first: render what it stored.
        const row = await ctx.db
          .selectFrom("experiment_exposures")
          .select("variant")
          .where("experiment_id", "=", exp.id)
          .where("unit_id", "=", input.unitId)
          .executeTakeFirstOrThrow();
        variant = row.variant;
      }
    }
    out[exp.key] = { experiment: exp.key, ...a, variant, firstExposure };
  }
  return out;
}

/**
 * D19: a completed order by `unitId` counts as a conversion in every running experiment the unit
 * was exposed to, once per unit (the first order), credited to the exposed variant. Runs inside
 * the order's transaction. Returns the experiment keys that counted it.
 */
export async function recordOrderConversion(
  trx: Transaction<DB> | Database,
  input: { storeId: string; unitId: string; orderId: string; valueCents: number; now: Date },
): Promise<string[]> {
  const rows = await sql<{ key: string }>`
    with ins as (
      insert into experiment_conversions
        (store_id, experiment_id, unit_id, variant, order_id, value_cents, converted_at)
      select e.store_id, e.experiment_id, e.unit_id, e.variant, ${input.orderId}::uuid, ${input.valueCents}, ${input.now}
      from experiment_exposures e
      join experiments x on x.id = e.experiment_id and x.store_id = e.store_id
      where e.store_id = ${input.storeId}::uuid and e.unit_id = ${input.unitId} and x.status = 'running'
      on conflict (experiment_id, unit_id) do nothing
      returning experiment_id
    )
    select x.key from ins join experiments x on x.id = ins.experiment_id order by x.key`.execute(trx);
  return rows.rows.map((r) => r.key);
}

// ---------------------------------------------------------------------------------------------
// Readout

/** The normal approximation needs a few conversions per arm; below this the readout waits. */
export const MIN_EXPOSURES_PER_VARIANT = 100;
export const MIN_CONVERSIONS_PER_VARIANT = 5;

export type Verdict = "not_enough_data" | "not_significant" | "better" | "worse";

export interface VariantStats extends Variant {
  exposures: number;
  conversions: number;
  /** conversions / exposures; null with no exposures. */
  conversionRate: number | null;
  revenueCents: number;
  simulatedExposures: number;
}

export interface Readout {
  experiment: Experiment;
  variants: VariantStats[];
  /** Each non-control variant against the control. */
  comparisons: { variant: string; verdict: Verdict; stats: ProportionComparison | null; summary: string }[];
  srm: SrmCheck | null;
  totals: { exposures: number; conversions: number; simulatedExposures: number };
  /** One sentence for the top of the page. */
  headline: string;
}

const pts = (x: number) => `${x >= 0 ? "+" : "−"}${formatDecimal(Math.abs(x * 100), 2)} pts`;
const pct = (x: number) => `${x >= 0 ? "+" : "−"}${formatDecimal(Math.abs(x * 100), 1)}%`;

export async function getExperimentReadout(ctx: StoreCtx, key: string): Promise<Readout> {
  const exp = await getExperiment(ctx, key);
  const exposures = await ctx.db
    .selectFrom("experiment_exposures")
    .select((eb) => [
      "variant",
      eb.fn.countAll<string>().as("n"),
      sql<string>`count(*) filter (where simulated)`.as("sim"),
    ])
    .where("store_id", "=", ctx.storeId)
    .where("experiment_id", "=", exp.id)
    .groupBy("variant")
    .execute();
  const conversions = await ctx.db
    .selectFrom("experiment_conversions")
    .select((eb) => [
      "variant",
      eb.fn.countAll<string>().as("n"),
      sql<string>`coalesce(sum(value_cents), 0)`.as("revenue"),
    ])
    .where("store_id", "=", ctx.storeId)
    .where("experiment_id", "=", exp.id)
    .groupBy("variant")
    .execute();

  const variants: VariantStats[] = exp.variants.map((v) => {
    const e = exposures.find((r) => r.variant === v.key);
    const c = conversions.find((r) => r.variant === v.key);
    const n = Number(e?.n ?? 0);
    const k = Number(c?.n ?? 0);
    return {
      ...v,
      exposures: n,
      conversions: k,
      conversionRate: n > 0 ? k / n : null,
      revenueCents: Number(c?.revenue ?? 0),
      simulatedExposures: Number(e?.sim ?? 0),
    };
  });

  const control = variants[0]!;
  const enough = (v: VariantStats) =>
    v.exposures >= MIN_EXPOSURES_PER_VARIANT && v.conversions >= MIN_CONVERSIONS_PER_VARIANT;
  const comparisons = variants.slice(1).map((v) => {
    if (!enough(control) || !enough(v)) {
      return {
        variant: v.key,
        verdict: "not_enough_data" as const,
        stats: null,
        summary: `${v.name}: not enough data yet (each variant needs ${MIN_EXPOSURES_PER_VARIANT} visitors and ${MIN_CONVERSIONS_PER_VARIANT} orders).`,
      };
    }
    const stats = compareProportions(control, v);
    const verdict: Verdict = !stats.significant ? "not_significant" : stats.absoluteLift > 0 ? "better" : "worse";
    const [lo, hi] = stats.absoluteCi;
    const rel = stats.relativeLift === null ? "" : ` (${pct(stats.relativeLift)})`;
    const conclusion =
      verdict === "not_significant"
        ? "Not significant yet: the interval includes no difference."
        : `Significant at 95% (p = ${stats.pValue!.toPrecision(2)}).`;
    return {
      variant: v.key,
      verdict,
      stats,
      summary: `${v.name}: ${pts(stats.absoluteLift)}${rel} against ${control.name}, 95% CI ${pts(lo)} to ${pts(hi)}. ${conclusion}`,
    };
  });

  const srm = sampleRatioMismatch(
    variants.map((v) => v.exposures),
    variants.map((v) => v.weight),
  );
  const totals = {
    exposures: variants.reduce((s, v) => s + v.exposures, 0),
    conversions: variants.reduce((s, v) => s + v.conversions, 0),
    simulatedExposures: variants.reduce((s, v) => s + v.simulatedExposures, 0),
  };

  let headline: string;
  if (totals.exposures === 0) headline = "No visitors have seen this experiment yet.";
  else if (srm?.mismatch) {
    headline =
      "Sample ratio mismatch: the split of visitors doesn't match the configured weights, so these results can't be trusted until the cause is found.";
  } else if (comparisons.every((c) => c.verdict === "not_enough_data")) headline = "Not enough data yet.";
  else if (comparisons.some((c) => c.verdict === "better" || c.verdict === "worse")) {
    headline = comparisons
      .filter((c) => c.verdict === "better" || c.verdict === "worse")
      .map(
        (c) =>
          `${variants.find((v) => v.key === c.variant)!.name} converts ${c.verdict} than ${control.name} (significant at 95%).`,
      )
      .join(" ");
  } else headline = "Not significant yet: no variant differs from the control at 95% confidence.";

  return { experiment: exp, variants, comparisons, srm, totals, headline };
}
