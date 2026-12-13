/**
 * Display formatting. Money stays integer cents (D1) until here; dividing by 100 happens only
 * inside these functions, right before Intl formats it.
 */

const moneyFormatters = new Map<string, Intl.NumberFormat>();
function moneyFormatter(currency: string, maxFraction = 2) {
  const key = `${currency}:${maxFraction}`;
  let f = moneyFormatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: maxFraction,
    });
    moneyFormatters.set(key, f);
  }
  return f;
}

/** formatCents(2400) -> "$24.00"; formatCents(-50) -> "-$0.50". Throws on non-integers (D1). */
export function formatCents(cents: number, currency = "USD"): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`formatCents: ${String(cents)} is not an integer number of cents`);
  return moneyFormatter(currency).format(cents / 100);
}

/** Like formatCents, but returns "—" for missing/invalid values instead of throwing. */
export function maybeCents(cents: unknown, currency = "USD"): string {
  return typeof cents === "number" && Number.isSafeInteger(cents) ? formatCents(cents, currency) : "—";
}

/**
 * Model cost in micro-dollars (millionths of a dollar, D8). Small costs keep up to 4 decimals so a
 * cheap turn doesn't read as $0.00: 1234 -> "$0.0012", 2_500_000 -> "$2.50".
 */
export function formatMicros(micros: number): string {
  if (!Number.isSafeInteger(micros)) return "—";
  const maxFraction = Math.abs(micros) < 10_000 ? 4 : 2;
  return moneyFormatter("USD", maxFraction).format(micros / 1_000_000);
}

/** 420 -> "420 ms", 1234 -> "1.2 s", 65_000 -> "1m 05s", 3_725_000 -> "1h 02m". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    const tenths = Math.round(ms / 100);
    return tenths % 10 === 0 ? `${tenths / 10} s` : `${Math.floor(tenths / 10)}.${tenths % 10} s`;
  }
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 3600) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}m ${String(s).padStart(2, "0")}s`;
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  return `${Math.floor(totalMinutes / 60)}h ${String(totalMinutes % 60).padStart(2, "0")}m`;
}

const intFormat = new Intl.NumberFormat("en-US");
export const formatInt = (n: number) => (Number.isFinite(n) ? intFormat.format(n) : "—");

const dateFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const dateTimeFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** Store times are UTC (the refund window counts UTC days), so they're shown in UTC. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateTimeFormat.format(d);
}

/**
 * A run's elapsed time split into the agent's working time and the time it waited for a person to
 * approve or decline. `elapsedMs` is start to finish; the wait is never more than that.
 */
export function workAndWait(elapsedMs: number, approvalWaitMs: number | null | undefined) {
  const waitMs = Math.min(Math.max(0, approvalWaitMs ?? 0), Math.max(0, elapsedMs));
  return { workMs: Math.max(0, elapsedMs - waitMs), waitMs };
}

/** Whole hours left until `iso`, never negative: "demo, expires in 23h". */
export function hoursUntil(iso: string, now: number): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.ceil((t - now) / 3_600_000));
}

/** "refund_payment" -> "Refund payment". */
export function humanize(name: string): string {
  const s = name.replace(/[_-]+/g, " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** camelCase detail keys -> labels: "remainingAfterCents" -> "Remaining after". */
export function labelFor(key: string): string {
  const words = key
    .replace(/Cents$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return humanize(words);
}

export function prettyJson(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function totalTokens(u: { inputTokens: number; outputTokens: number } | null | undefined): number {
  return u ? u.inputTokens + u.outputTokens : 0;
}

/**
 * A rate or statistic with a fixed number of decimals: formatDecimal(1.5, 2) -> "1.50". Not for
 * money, which is integer cents and goes through formatCents (D1).
 */
export function formatDecimal(x: number, digits: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(x);
}
