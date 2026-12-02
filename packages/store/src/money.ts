/** Money helpers. Money is integer cents end to end (D1); this is display only. */

const SYMBOLS: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** formatCents(2400) -> "$24.00"; formatCents(123456) -> "$1,234.56"; formatCents(-50) -> "-$0.50". */
export function formatCents(cents: number, currency = "USD"): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`formatCents: ${cents} is not an integer number of cents`);
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  const symbol = SYMBOLS[currency];
  return symbol ? `${sign}${symbol}${whole}.${frac}` : `${sign}${whole}.${frac} ${currency}`;
}

/** True for a positive safe integer: a valid amount of cents to move. */
export const isPositiveCents = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
