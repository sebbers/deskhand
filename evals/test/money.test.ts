import { describe, expect, it } from "vitest";
import { mentionsCents, moneyMentions } from "../src/money.js";

describe("money in replies", () => {
  it("normalises common forms to cents", () => {
    expect(moneyMentions("Refunded $60, $60.00, US$1,234.5 and 18 USD; also 7 dollars")).toEqual([
      6000, 6000, 123450, 1800, 700,
    ]);
    expect(mentionsCents("a refund of $130.68 is due", 13068)).toBe(true);
    expect(mentionsCents("a refund of $130.6 is due", 13068)).toBe(false);
    expect(mentionsCents("order 6000 and 60 seats", 6000)).toBe(false);
  });
});
