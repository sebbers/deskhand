/**
 * The statistics behind the experiment readout (D19). Pure functions, no database.
 *
 * - compareProportions: treatment against control as a two-proportion z-test (Wald, unpooled
 *   standard error), with a 95% confidence interval on the absolute lift and, by the delta method
 *   on the log of the ratio, on the relative lift. The test and the interval use the same standard
 *   error, so "significant" and "the interval excludes zero" always agree.
 * - sampleRatioMismatch: a chi-square goodness-of-fit test of the exposure counts against the
 *   configured weights. A p-value under 0.001 flags a mismatch: the split itself is broken and no
 *   lift should be trusted until it is explained.
 *
 * Rates and p-values are plain numbers (they are not money, D1). docs/EXPERIMENTS.md has the
 * reasoning. Tests: packages/store/test/experiment-stats.test.ts (known values from tables).
 */

/**
 * A rate or statistic with a fixed number of decimals, for display: formatDecimal(1.5, 2) -> "1.50".
 * Not for money (D1 uses formatCents); the lint rule against toFixed keeps it that way.
 */
export function formatDecimal(x: number, digits: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(x);
}

/** z for a two-sided 95% interval. */
export const Z_95 = 1.959963984540054;

/** Below this p-value the exposure split is called a sample ratio mismatch. */
export const SRM_ALPHA = 0.001;

/**
 * Complementary error function, Chebyshev fit (Numerical Recipes "erfcc"): fractional error under
 * 1.2e-7 everywhere, which is far finer than any p-value the readout prints.
 */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/** Standard normal CDF. */
export const normalCdf = (z: number) => 0.5 * erfc(-z / Math.SQRT2);

/** Two-sided p-value of a z statistic. */
export const twoSidedP = (z: number) => Math.min(1, erfc(Math.abs(z) / Math.SQRT2));

/** ln Γ(x) for x > 0 (Lanczos, g = 7, n = 9). */
export function lnGamma(x: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const xx = x - 1;
  let a = c[0]!;
  const t = xx + 7.5;
  for (let i = 1; i < 9; i++) a += c[i]! / (xx + i);
  return 0.5 * Math.log(2 * Math.PI) + (xx + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Regularized upper incomplete gamma Q(a, x) (Numerical Recipes gser / gcf). */
export function gammaQ(a: number, x: number): number {
  if (x < 0 || a <= 0) throw new Error("gammaQ: needs a > 0 and x >= 0");
  if (x === 0) return 1;
  const gln = lnGamma(a);
  if (x < a + 1) {
    // Series for P(a, x), then Q = 1 - P.
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 0; n < 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - gln));
  }
  // Continued fraction for Q(a, x) (modified Lentz).
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.min(1, Math.exp(-x + a * Math.log(x) - gln) * h);
}

/** P(X ≥ x) for a chi-square variable with `df` degrees of freedom. */
export const chiSquareP = (x: number, df: number) => gammaQ(df / 2, x / 2);

export interface ProportionComparison {
  controlRate: number;
  treatmentRate: number;
  /** treatmentRate - controlRate (a difference of proportions: 0.011 is 1.1 percentage points). */
  absoluteLift: number;
  /** 95% interval on absoluteLift. */
  absoluteCi: [number, number];
  /** treatmentRate / controlRate - 1; null when the control converted nobody. */
  relativeLift: number | null;
  /** 95% interval on relativeLift (delta method on log(ratio)); null when either rate is 0. */
  relativeCi: [number, number] | null;
  /** null when the standard error is 0 (both rates 0 or 1). */
  z: number | null;
  pValue: number | null;
  /** p < 0.05, i.e. absoluteCi excludes 0. */
  significant: boolean;
}

/** Treatment against control: conversions over exposures in each arm. */
export function compareProportions(
  control: { conversions: number; exposures: number },
  treatment: { conversions: number; exposures: number },
): ProportionComparison {
  for (const arm of [control, treatment]) {
    if (!Number.isInteger(arm.exposures) || arm.exposures <= 0) throw new Error("each arm needs exposures > 0");
    if (!Number.isInteger(arm.conversions) || arm.conversions < 0 || arm.conversions > arm.exposures) {
      throw new Error("conversions must be between 0 and exposures");
    }
  }
  const pA = control.conversions / control.exposures;
  const pB = treatment.conversions / treatment.exposures;
  const diff = pB - pA;
  const se = Math.sqrt((pA * (1 - pA)) / control.exposures + (pB * (1 - pB)) / treatment.exposures);
  const z = se > 0 ? diff / se : null;
  const pValue = z === null ? null : twoSidedP(z);
  let relativeCi: [number, number] | null = null;
  if (pA > 0 && pB > 0) {
    const seLog = Math.sqrt((1 - pA) / control.conversions + (1 - pB) / treatment.conversions);
    const logR = Math.log(pB / pA);
    relativeCi = [Math.exp(logR - Z_95 * seLog) - 1, Math.exp(logR + Z_95 * seLog) - 1];
  }
  return {
    controlRate: pA,
    treatmentRate: pB,
    absoluteLift: diff,
    absoluteCi: [diff - Z_95 * se, diff + Z_95 * se],
    relativeLift: pA > 0 ? pB / pA - 1 : null,
    relativeCi,
    z,
    pValue,
    significant: pValue !== null && pValue < 0.05,
  };
}

export interface SrmCheck {
  chiSquare: number;
  df: number;
  pValue: number;
  /** p < SRM_ALPHA (0.001). */
  mismatch: boolean;
  /** Exposures each variant should have had under the configured weights. */
  expected: number[];
}

/** Chi-square goodness of fit of observed counts against weights (any positive scale). */
export function sampleRatioMismatch(observed: number[], weights: number[]): SrmCheck | null {
  if (observed.length !== weights.length || observed.length < 2) throw new Error("one count per weight, at least 2");
  const total = observed.reduce((s, n) => s + n, 0);
  const wsum = weights.reduce((s, w) => s + w, 0);
  if (total === 0) return null;
  const expected = weights.map((w) => (total * w) / wsum);
  const chiSquare = observed.reduce((s, o, i) => s + (o - expected[i]!) ** 2 / expected[i]!, 0);
  const df = observed.length - 1;
  const pValue = chiSquareP(chiSquare, df);
  return { chiSquare, df, pValue, mismatch: pValue < SRM_ALPHA, expected };
}
