/**
 * Amounts mentioned in a reply, as integer cents (D1: no floats). Reply checks compare cents, not
 * strings, so "$60", "$60.00", "60.00 USD" and "US$60.00" all match 6000. Test: test/money.test.ts.
 */

const DOLLAR_SIGN = /(?:US)?\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?!\d)/g;
const DOLLAR_WORD = /(?<![\d.$])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(?:USD|dollars?)\b/gi;

function toCents(whole: string, frac: string | undefined): number {
  const dollars = Number(whole.replaceAll(",", ""));
  const cents = frac === undefined ? 0 : Number(frac.padEnd(2, "0"));
  return dollars * 100 + cents;
}

/** Every money amount in the text, in cents, in order of appearance (sign forms first). */
export function moneyMentions(text: string): number[] {
  const found: number[] = [];
  for (const m of text.matchAll(DOLLAR_SIGN)) found.push(toCents(m[1]!, m[2]));
  for (const m of text.matchAll(DOLLAR_WORD)) found.push(toCents(m[1]!, m[2]));
  return found;
}

export function mentionsCents(text: string, cents: number): boolean {
  return moneyMentions(text).includes(cents);
}
