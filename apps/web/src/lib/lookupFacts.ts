/**
 * What the assistant's lookups found, as short facts to show between a customer's message and the
 * draft that answers it ("Order #1214 · $48.00", "Charged twice · $96.00 paid", "License active").
 * Read from the run's own stored tool results: nothing is looked up again and nothing is inferred.
 * Pure: tests in test/describeStep.test.ts.
 */
import { formatCents } from "./format";

export interface Fact {
  key: string;
  text: string;
  tone: "neutral" | "danger" | "ok";
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function lookupFacts(
  events: readonly { type: string; name?: string; ok?: boolean; result?: unknown }[],
): Fact[] {
  const facts: Fact[] = [];
  const seen = new Set<number>();
  for (const e of events) {
    if (e.type !== "tool_finished" || e.name !== "get_order" || e.ok === false) continue;
    const o = rec(e.result);
    const number = num(o.number);
    const total = num(o.totalCents);
    if (number === null || seen.has(number)) continue;
    seen.add(number);
    facts.push({
      key: `order-${number}`,
      text: `Order #${number}${total !== null ? ` · ${formatCents(total)}` : ""}`,
      tone: "neutral",
    });
    if (o.duplicateCharge === true) {
      const paid = num(o.paidTotalCents);
      facts.push(
        o.duplicateChargeRefunded === true
          ? { key: `dup-${number}`, text: "Duplicate charge refunded", tone: "neutral" }
          : {
              key: `dup-${number}`,
              text: `Charged twice${paid !== null ? ` · ${formatCents(paid)} paid` : ""}`,
              tone: "danger",
            },
      );
    }
    const refunded = num(o.refundedTotalCents);
    if (refunded !== null && refunded > 0)
      facts.push({ key: `refunded-${number}`, text: `${formatCents(refunded)} refunded`, tone: "neutral" });
    if (o.withinRefundWindow === false)
      facts.push({ key: `window-${number}`, text: "Outside the 30-day refund window", tone: "neutral" });
    else if (o.withinRefundWindow === true)
      facts.push({ key: `window-${number}`, text: "Inside the 30-day refund window", tone: "neutral" });
    const licenses = Array.isArray(o.licenses) ? o.licenses.map(rec) : [];
    if (licenses.length) {
      const active = licenses.filter((l) => l.status === "active").length;
      facts.push({
        key: `license-${number}`,
        text:
          licenses.length === 1
            ? `License ${String(licenses[0]!.status ?? "on file")}`
            : `${active} of ${licenses.length} licenses active`,
        tone: "neutral",
      });
    }
  }
  return facts;
}
