/**
 * The plain-language line for a tool step in the assistant column, and the facts a message page
 * shows from the lookups behind a draft. Both read only what the tool call and its result say.
 */
import { describe, expect, it } from "vitest";
import { stepNote, stepTitle } from "../src/agent/describeStep";
import { lookupFacts } from "../src/lib/lookupFacts";

const order = {
  number: 1214,
  totalCents: 4800,
  paidTotalCents: 9600,
  refundedTotalCents: 0,
  duplicateCharge: true,
  duplicateChargeRefunded: false,
  withinRefundWindow: true,
  payments: [{ id: "p1" }, { id: "p2" }],
  licenses: [{ status: "active" }],
};

describe("stepTitle", () => {
  it("says what each tool did in plain words, with the order number or the customer's name when known", () => {
    const ok = (name: string, input: unknown = {}, result: unknown = {}) =>
      stepTitle({ name, input, result, status: "ok" });
    expect(ok("get_support_message")).toBe("Read the message");
    expect(ok("get_order", { orderNumber: 1214 })).toBe("Looked up order 1214");
    expect(ok("get_order", { orderId: "x" }, order)).toBe("Looked up order 1214");
    expect(ok("get_customer", {}, { name: "Felix Brandt" })).toBe("Looked up Felix Brandt");
    expect(ok("find_customers", { query: "Ada" })).toBe("Looked for “Ada”");
    expect(ok("reply_to_customer")).toBe("Wrote a draft");
    expect(ok("refund_payment")).toBe("Proposed a refund");
  });

  it("covers every tool the agent has, so none falls back to its raw name", () => {
    const tools = [
      "add_note",
      "cancel_subscription",
      "change_seats",
      "deactivate_activation",
      "find_customers",
      "get_customer",
      "get_license",
      "get_order",
      "get_subscription",
      "get_support_message",
      "issue_credit",
      "list_orders",
      "list_support_messages",
      "refund_payment",
      "reply_to_customer",
      "resend_receipt",
      "revoke_license",
    ];
    for (const name of tools) {
      const title = stepTitle({ name, input: {}, status: "ok" });
      expect(title, name).not.toContain("_");
      expect(title.toLowerCase(), name).not.toBe(name.replaceAll("_", " "));
    }
    // A tool this file has not heard of still reads as words.
    expect(stepTitle({ name: "merge_customers", input: {}, status: "ok" })).toBe("Merge customers");
  });

  it("a running step is in the present tense and a failed one says it was not done", () => {
    expect(stepTitle({ name: "get_order", input: { orderNumber: 7 }, status: "running" })).toBe("Looking up order 7…");
    expect(stepTitle({ name: "refund_payment", input: {}, status: "error" })).toBe("Not done: proposed a refund");
    // A guarded tool waiting for a person has already written its draft or made its proposal.
    expect(stepTitle({ name: "reply_to_customer", toolKind: "guarded", input: {}, status: "running" })).toBe(
      "Wrote a draft",
    );
  });
});

describe("stepNote", () => {
  it("adds what a lookup found, and why a guarded step stopped", () => {
    expect(stepNote({ name: "get_order", input: {}, status: "ok", result: order }, "read")).toBe(
      "2 payments, $96.00 paid for a $48.00 order",
    );
    expect(
      stepNote({ name: "get_order", input: {}, status: "ok", result: { ...order, duplicateCharge: false } }, "read"),
    ).toBe("Total $48.00");
    expect(stepNote({ name: "reply_to_customer", input: {}, status: "running" }, "guarded")).toBe(
      "Stopped here. This needs a person.",
    );
    expect(
      stepNote({ name: "reply_to_customer", input: {}, status: "ok", result: { status: "declined" } }, "guarded"),
    ).toBe("Declined. Nothing was done.");
    expect(stepNote({ name: "get_support_message", input: {}, status: "ok", result: {} }, "read")).toBeNull();
  });

  it("an agent-level refusal is said in plain words; other errors keep their message", () => {
    const refused = { code: "agent_level", message: "refund_payment is off at draft_only" };
    expect(stepNote({ name: "refund_payment", input: {}, status: "error", error: refused }, "guarded")).toBe(
      "Off at this store's agent level.",
    );
    expect(
      stepNote(
        { name: "get_order", input: {}, status: "error", error: { code: "not_found", message: "No such order" } },
        "read",
      ),
    ).toBe("No such order");
  });
});

describe("lookupFacts", () => {
  const found = (result: unknown, ok = true) => ({ type: "tool_finished", name: "get_order", ok, result });

  it("turns an order lookup into the facts shown as pills, the double charge marked", () => {
    expect(lookupFacts([{ type: "tool_started", name: "get_order" }, found(order)])).toEqual([
      { key: "order-1214", text: "Order #1214 · $48.00", tone: "neutral" },
      { key: "dup-1214", text: "Charged twice · $96.00 paid", tone: "danger" },
      { key: "window-1214", text: "Inside the 30-day refund window", tone: "neutral" },
      { key: "license-1214", text: "License active", tone: "neutral" },
    ]);
  });

  it("says a refunded duplicate is refunded, and counts several licenses", () => {
    const texts = lookupFacts([
      found({
        ...order,
        duplicateChargeRefunded: true,
        refundedTotalCents: 4800,
        withinRefundWindow: false,
        licenses: [{ status: "active" }, { status: "revoked" }],
      }),
    ]).map((f) => f.text);
    expect(texts).toEqual([
      "Order #1214 · $48.00",
      "Duplicate charge refunded",
      "$48.00 refunded",
      "Outside the 30-day refund window",
      "1 of 2 licenses active",
    ]);
  });

  it("shows nothing it was not told: failed lookups, other tools and repeats add no facts", () => {
    expect(lookupFacts([])).toEqual([]);
    expect(
      lookupFacts([found(order, false), { type: "tool_finished", name: "get_customer", ok: true, result: order }]),
    ).toEqual([]);
    expect(lookupFacts([found(order), found(order)])).toHaveLength(4);
    expect(lookupFacts([found({ number: 9 })])).toEqual([{ key: "order-9", text: "Order #9", tone: "neutral" }]);
  });
});
