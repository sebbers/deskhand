/**
 * Model prices in integer micro-dollars per million tokens, and per-turn cost in integer
 * micro-dollars (D8). Integer math only: BigInt for the multiply, rounded up so the spend cap (D9)
 * never under-counts.
 *
 * Defaults cover the Claude models. Other models (OpenAI included) are not hard-coded: give them in
 * DESKHAND_PRICES as JSON, e.g.
 *   {"gpt-x": {"input": 1250000, "output": 10000000, "cacheRead": 125000, "cacheWrite": 0}}
 * A model with no price is an error at run start (UnpricedModelError). DESKHAND_ALLOW_UNPRICED=1
 * lets such runs go ahead with cost recorded as 0; those runs don't count toward the spend cap,
 * which is why it is off by default.
 */
import { z } from "zod";
import { UnpricedModelError } from "./errors.js";
import type { Usage } from "./types.js";

export interface ModelPrice {
  /** micro-dollars per million uncached input tokens */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const micros = z.number().int().nonnegative();
const PriceSchema = z.object({ input: micros, output: micros, cacheRead: micros, cacheWrite: micros });
const PriceTableSchema = z.record(z.string(), PriceSchema);

/** $1 = 1_000_000 micro-dollars. */
export const DEFAULT_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-haiku-5-5": { input: 100_000, output: 500_000, cacheRead: 10_000, cacheWrite: 125_000 },
  "claude-sonnet-5-5": { input: 2_000_000, output: 10_000_000, cacheRead: 100_000, cacheWrite: 2_500_000 },
  "claude-opus-5-5": { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 },
  // The scripted fake provider, so tests exercise cost and the spend cap with round numbers.
  fake: { input: 1_000_000, output: 2_000_000, cacheRead: 100_000, cacheWrite: 1_250_000 },
};

export interface PricingConfig {
  /** Extra or overriding prices. */
  prices?: Record<string, ModelPrice>;
  /** Allow models without a price (cost recorded as 0). */
  allowUnpriced?: boolean;
}

export interface Pricing {
  priceFor(model: string): ModelPrice | null;
  /** Throws UnpricedModelError for an unpriced model unless allowUnpriced. */
  costMicros(usage: Usage, model: string): number;
}

/** Reads DESKHAND_PRICES (JSON) and DESKHAND_ALLOW_UNPRICED from an env object. */
export function pricingConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PricingConfig {
  const config: PricingConfig = { allowUnpriced: env.DESKHAND_ALLOW_UNPRICED === "1" };
  if (env.DESKHAND_PRICES) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(env.DESKHAND_PRICES);
    } catch {
      throw new Error("DESKHAND_PRICES is not valid JSON");
    }
    const result = PriceTableSchema.safeParse(parsed);
    if (!result.success) {
      throw new Error(`DESKHAND_PRICES is invalid: ${z.prettifyError(result.error)}`);
    }
    config.prices = result.data;
  }
  return config;
}

const MILLION = 1_000_000n;

function part(tokens: number, pricePerMillion: number): bigint {
  if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error(`token count ${tokens} is not a whole number`);
  return BigInt(tokens) * BigInt(pricePerMillion);
}

export function costMicros(usage: Usage, price: ModelPrice): number {
  const total =
    part(usage.inputTokens, price.input) +
    part(usage.outputTokens, price.output) +
    part(usage.cacheReadTokens, price.cacheRead) +
    part(usage.cacheWriteTokens, price.cacheWrite);
  const rounded = (total + MILLION - 1n) / MILLION; // ceil
  const n = Number(rounded);
  if (!Number.isSafeInteger(n)) throw new Error("cost is outside the safe integer range");
  return n;
}

export function createPricing(config: PricingConfig = {}): Pricing {
  const table: Record<string, ModelPrice> = { ...DEFAULT_PRICES };
  if (config.prices) {
    for (const [model, price] of Object.entries(config.prices)) table[model] = PriceSchema.parse(price);
  }
  const priceFor = (model: string) => table[model] ?? null;
  return {
    priceFor,
    costMicros(usage, model) {
      const price = priceFor(model);
      if (!price) {
        if (config.allowUnpriced) return 0;
        throw new UnpricedModelError(model);
      }
      return costMicros(usage, price);
    },
  };
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}
