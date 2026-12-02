import { describe, expect, it } from "vitest";
import { UnpricedModelError } from "../src/errors.js";
import { costMicros, createPricing, DEFAULT_PRICES, pricingConfigFromEnv } from "../src/pricing.js";

describe("pricing (D8 integer micro-dollars)", () => {
  it("prices Claude models from the defaults", () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    };
    // $0.10 + $0.50 + $0.01 + $0.125
    expect(costMicros(usage, DEFAULT_PRICES["claude-haiku-5-5"]!)).toBe(735_000);
    // $2 + $10 + $0.10 + $2.50
    expect(costMicros(usage, DEFAULT_PRICES["claude-sonnet-5-5"]!)).toBe(14_600_000);
    // $4 + $20 + $0.20 + $5
    expect(costMicros(usage, DEFAULT_PRICES["claude-opus-5-5"]!)).toBe(29_200_000);
  });

  it("rounds up and stays integer", () => {
    const one = { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costMicros(one, DEFAULT_PRICES["claude-haiku-5-5"]!)).toBe(1); // 0.1 micro -> 1
    const big = { inputTokens: 9_000_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costMicros(big, DEFAULT_PRICES["claude-opus-5-5"]!)).toBe(36_000_000_000);
  });

  it("refuses unpriced models unless allowed", () => {
    const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(() => createPricing().costMicros(zero, "gpt-x")).toThrow(UnpricedModelError);
    expect(createPricing({ allowUnpriced: true }).costMicros({ ...zero, inputTokens: 5 }, "gpt-x")).toBe(0);
  });

  it("reads prices and the unpriced flag from the environment", () => {
    const config = pricingConfigFromEnv({
      DESKHAND_PRICES: JSON.stringify({
        "gpt-x": { input: 1_000_000, output: 4_000_000, cacheRead: 100_000, cacheWrite: 0 },
      }),
      DESKHAND_ALLOW_UNPRICED: "1",
    });
    expect(config.allowUnpriced).toBe(true);
    const usage = { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 1000, cacheWriteTokens: 0 };
    expect(createPricing(config).costMicros(usage, "gpt-x")).toBe(1000 + 4000 + 100);
    expect(() =>
      pricingConfigFromEnv({ DESKHAND_PRICES: '{"m": {"input": 1.5, "output": 1, "cacheRead": 0, "cacheWrite": 0}}' }),
    ).toThrow(/DESKHAND_PRICES/);
    expect(() => pricingConfigFromEnv({ DESKHAND_PRICES: "nope" })).toThrow(/JSON/);
  });
});
