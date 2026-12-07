import { describe, expect, it } from "vitest";
import {
  formatCents,
  formatDuration,
  formatMicros,
  hoursUntil,
  labelFor,
  maybeCents,
  workAndWait,
} from "../src/lib/format";

describe("formatCents (D1: integer cents, divided only for display)", () => {
  it("formats cents as dollars", () => {
    expect(formatCents(2400)).toBe("$24.00");
    expect(formatCents(12000)).toBe("$120.00");
    expect(formatCents(13068)).toBe("$130.68");
    expect(formatCents(123456789)).toBe("$1,234,567.89");
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(-50)).toBe("-$0.50");
    expect(formatCents(1)).toBe("$0.01");
  });

  it("uses the currency given", () => {
    expect(formatCents(2400, "EUR")).toBe("€24.00");
  });

  it("refuses non-integers instead of rounding", () => {
    expect(() => formatCents(24.5)).toThrow(/not an integer/);
    expect(() => formatCents(Number.NaN)).toThrow();
    expect(maybeCents(24.5)).toBe("—");
    expect(maybeCents(undefined)).toBe("—");
    expect(maybeCents(4800)).toBe("$48.00");
  });
});

describe("workAndWait", () => {
  it("splits elapsed time into the agent's working time and the approver's", () => {
    expect(workAndWait(49_500, 48_300)).toEqual({ workMs: 1200, waitMs: 48_300 });
    expect(workAndWait(900, 0)).toEqual({ workMs: 900, waitMs: 0 });
    expect(workAndWait(900, undefined)).toEqual({ workMs: 900, waitMs: 0 });
    // Clocks differ (server wait, stored timestamps): the wait is never more than the elapsed time.
    expect(workAndWait(1000, 1200)).toEqual({ workMs: 0, waitMs: 1000 });
  });
});

describe("formatMicros", () => {
  it("formats micro-dollars, keeping precision for small costs", () => {
    expect(formatMicros(0)).toBe("$0.00");
    expect(formatMicros(1234)).toBe("$0.0012");
    expect(formatMicros(9999)).toBe("$0.01");
    expect(formatMicros(10_000)).toBe("$0.01");
    expect(formatMicros(2_500_000)).toBe("$2.50");
    expect(formatMicros(123_456_789)).toBe("$123.46");
  });
});

describe("formatDuration", () => {
  it("picks a readable unit", () => {
    expect(formatDuration(0)).toBe("0 ms");
    expect(formatDuration(420)).toBe("420 ms");
    expect(formatDuration(1000)).toBe("1 s");
    expect(formatDuration(1234)).toBe("1.2 s");
    expect(formatDuration(59_940)).toBe("59.9 s");
    expect(formatDuration(65_000)).toBe("1m 05s");
    expect(formatDuration(3_725_000)).toBe("1h 02m");
    expect(formatDuration(-1)).toBe("—");
  });
});

describe("helpers", () => {
  it("counts whole hours until expiry, never negative", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(hoursUntil("2026-12-02T10:00:00Z", now)).toBe(24);
    expect(hoursUntil("2026-12-01T10:30:00Z", now)).toBe(1);
    expect(hoursUntil("2026-12-01T09:00:00Z", now)).toBe(0);
  });

  it("labels detail keys", () => {
    expect(labelFor("remainingAfterCents")).toBe("Remaining after");
    expect(labelFor("withinRefundWindow")).toBe("Within refund window");
    expect(labelFor("customer")).toBe("Customer");
  });
});
