/**
 * D19: the readout's statistics against known values (normal and chi-square tables, and scipy:
 * stats.norm, stats.chi2.sf, stats.chisquare). Pure functions, no database.
 */
import { describe, expect, it } from "vitest";
import {
  chiSquareP,
  compareProportions,
  lnGamma,
  normalCdf,
  sampleRatioMismatch,
  twoSidedP,
  Z_95,
} from "../src/index.js";

describe("normal distribution", () => {
  it("matches table values", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1)).toBeCloseTo(0.8413447460685429, 6);
    expect(normalCdf(Z_95)).toBeCloseTo(0.975, 6);
    expect(normalCdf(-2.5758293035489)).toBeCloseTo(0.005, 6);
    expect(twoSidedP(Z_95)).toBeCloseTo(0.05, 6);
    expect(twoSidedP(-Z_95)).toBeCloseTo(0.05, 6);
  });
});

describe("chi-square p-values", () => {
  it("matches critical values and scipy", () => {
    expect(lnGamma(5)).toBeCloseTo(Math.log(24), 10);
    expect(lnGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 10);
    expect(chiSquareP(3.841458820694124, 1)).toBeCloseTo(0.05, 8);
    expect(chiSquareP(5.991464547107979, 2)).toBeCloseTo(0.05, 8);
    expect(chiSquareP(10.827566170662733, 1)).toBeCloseTo(0.001, 8);
    expect(chiSquareP(16.918977604620448, 9)).toBeCloseTo(0.05, 8);
    expect(chiSquareP(0.5, 4)).toBeCloseTo(0.9735009788392561, 8); // series branch
    expect(chiSquareP(25, 3) / 1.544049829110137e-5).toBeCloseTo(1, 6); // continued fraction
    expect(chiSquareP(0, 2)).toBe(1);
  });
});

describe("compareProportions (two-proportion z-test, unpooled)", () => {
  it("matches a worked example: 200/1000 against 250/1000", () => {
    const r = compareProportions({ conversions: 200, exposures: 1000 }, { conversions: 250, exposures: 1000 });
    expect(r.controlRate).toBe(0.2);
    expect(r.treatmentRate).toBe(0.25);
    expect(r.absoluteLift).toBeCloseTo(0.05, 12);
    expect(r.relativeLift).toBeCloseTo(0.25, 12);
    expect(r.z).toBeCloseTo(2.6822089039290997, 9);
    expect(r.pValue).toBeCloseTo(0.007313777221710673, 6);
    expect(r.absoluteCi[0]).toBeCloseTo(0.01346362168753984, 9);
    expect(r.absoluteCi[1]).toBeCloseTo(0.08653637831246014, 9);
    expect(r.relativeCi![0]).toBeCloseTo(0.06094625083756311, 9);
    expect(r.relativeCi![1]).toBeCloseTo(0.47274190258600335, 9);
    expect(r.significant).toBe(true);
  });

  it("is not significant when the interval spans zero, and the two always agree", () => {
    const r = compareProportions({ conversions: 30, exposures: 1000 }, { conversions: 38, exposures: 1000 });
    expect(r.significant).toBe(false);
    expect(r.absoluteCi[0]).toBeLessThan(0);
    expect(r.absoluteCi[1]).toBeGreaterThan(0);
    for (let k = 0; k <= 80; k++) {
      const c = compareProportions({ conversions: 40, exposures: 1000 }, { conversions: k, exposures: 1000 });
      const excludesZero = c.absoluteCi[0] > 0 || c.absoluteCi[1] < 0;
      if (c.pValue !== null && Math.abs(c.pValue - 0.05) > 1e-9) expect(c.significant).toBe(excludesZero);
    }
  });

  it("handles zero conversions and refuses impossible counts", () => {
    const zero = compareProportions({ conversions: 0, exposures: 100 }, { conversions: 0, exposures: 100 });
    expect(zero.z).toBeNull();
    expect(zero.pValue).toBeNull();
    expect(zero.relativeLift).toBeNull();
    expect(zero.significant).toBe(false);
    const fromZero = compareProportions({ conversions: 0, exposures: 100 }, { conversions: 5, exposures: 100 });
    expect(fromZero.relativeLift).toBeNull();
    expect(fromZero.relativeCi).toBeNull();
    expect(() => compareProportions({ conversions: 5, exposures: 0 }, { conversions: 1, exposures: 10 })).toThrow();
    expect(() => compareProportions({ conversions: 11, exposures: 10 }, { conversions: 1, exposures: 10 })).toThrow();
  });
});

describe("sampleRatioMismatch", () => {
  it("matches scipy.stats.chisquare and flags only below p = 0.001", () => {
    const ok = sampleRatioMismatch([5100, 4900], [50, 50])!;
    expect(ok.chiSquare).toBeCloseTo(4, 10);
    expect(ok.pValue).toBeCloseTo(0.045500263896358445, 8);
    expect(ok.mismatch).toBe(false);
    const bad = sampleRatioMismatch([5300, 4700], [50, 50])!;
    expect(bad.chiSquare).toBeCloseTo(36, 10);
    expect(bad.pValue / 1.973175290075393e-9).toBeCloseTo(1, 5);
    expect(bad.mismatch).toBe(true);
  });

  it("uses the configured weights, and has nothing to say with no exposures", () => {
    expect(sampleRatioMismatch([2000, 8000], [20, 80])!.chiSquare).toBe(0);
    expect(sampleRatioMismatch([5000, 5000], [20, 80])!.mismatch).toBe(true);
    expect(sampleRatioMismatch([0, 0], [50, 50])).toBeNull();
  });
});
