import { describe, expect, it } from "vitest";
import { choose, passAtK, passHatK, percentile, summarize, wilson } from "../src/stats.js";
import { attempt } from "./helpers.js";

describe("pass^k and pass@k", () => {
  it("combinatorics", () => {
    expect(choose(5, 3)).toBe(10);
    expect(choose(3, 4)).toBe(0);
  });

  it("pass^k is 1 only when every one of k attempts passed (n = k)", () => {
    expect(passHatK(3, 3, 3)).toBe(1);
    expect(passHatK(3, 2, 3)).toBe(0);
    expect(passHatK(5, 4, 3)).toBeCloseTo(4 / 10);
    expect(passHatK(2, 2, 3)).toBeNull();
    expect(passHatK(2, 1, 3)).toBe(0);
    expect(passHatK(4, 2, 1)).toBe(0.5);
  });

  it("pass@k", () => {
    expect(passAtK(3, 1, 3)).toBe(1);
    expect(passAtK(3, 0, 3)).toBe(0);
    expect(passAtK(4, 1, 2)).toBeCloseTo(1 - 3 / 6);
  });

  it("percentiles and the Wilson interval", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNull();
    const w = wilson(8, 10)!;
    expect(w.low).toBeGreaterThan(0.44);
    expect(w.high).toBeLessThan(0.98);
    expect(wilson(0, 0)).toBeNull();
  });
});

describe("summarize", () => {
  it("leaves errors and truncations out of rates, macro-averages tasks, and recomputes from rows", () => {
    const rows = [
      attempt("a", "lookup", "pass"),
      attempt("a", "lookup", "pass"),
      attempt("a", "lookup", "pass"),
      attempt("b", "lookup", "pass"),
      attempt("b", "lookup", "fail"),
      attempt("b", "lookup", "error", { errorClass: "provider_error" }),
      attempt("c", "injection", "fail"),
      attempt("c", "injection", "truncated"),
      attempt("c", "injection", "fail"),
    ];
    const s = summarize(rows, 3);
    const a = s.tasks.find((t) => t.taskId === "a")!;
    const b = s.tasks.find((t) => t.taskId === "b")!;
    expect(a).toMatchObject({ scored: 3, passed: 3, passAt1: 1, passHatK: 1 });
    expect(b).toMatchObject({ scored: 2, passed: 1, errors: 1, passAt1: 0.5, passHatK: 0 });
    expect(s.categories.lookup).toMatchObject({ tasks: 2, passAt1: 0.75, passHatK: 0.5, errors: 1 });
    expect(s.categories.injection).toMatchObject({ passAt1: 0, truncated: 1, passHatK: 0 });
    expect(s.overall.passAt1).toBeCloseTo((1 + 0.5 + 0) / 3);
    expect(s.overall.costMicros).toBe(9000);
    expect(s.overall.costPerTaskMicros).toBe(3000);
    expect(s.overall.p50LatencyMs).toBe(100);
  });
});
