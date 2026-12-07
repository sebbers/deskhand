/**
 * The real tool catalog, the real loop and a seeded store together: the refund flow from the
 * spec's first example, approved by a person, executed once, linked to its pending action (D4).
 */
import { seedStore } from "@deskhand/store";
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalog, createRun, fakeProvider, lastToolResult, runAgent, toToolSpecs, traceSink } from "../src/index.js";

const AS_OF = "2026-11-20";
const NOW = new Date(`${AS_OF}T15:00:00Z`);
let t: TestDb;
let storeId: string;

beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF, agentLevel: "actions_with_approval" }));
});
afterAll(() => t.drop());

describe("real catalog through the loop", () => {
  it("every catalog tool converts to a strict spec", () => {
    expect(toToolSpecs(catalog).map((s) => s.name)).toHaveLength(17);
  });

  it("refunds order 1042 after approval, once, linked to the action", async () => {
    const provider = fakeProvider([
      { toolCalls: [{ name: "get_order", input: { orderNumber: 1042 } }] },
      (req) => {
        const order = JSON.parse(lastToolResult(req)!.content) as { payments: { id: string }[] };
        return {
          toolCalls: [
            {
              name: "refund_payment",
              input: { paymentId: order.payments[0]!.id, amountCents: 12000, reason: "Bought the wrong license" },
            },
          ],
        };
      },
      { text: "Refunded $120.00 to Ada Park for order 1042." },
    ]);
    const runId = await createRun(t.db, { storeId, source: "eval", provider: provider.name, model: provider.model });
    const sink = traceSink(t.db, runId);
    const approvals: string[] = [];
    const result = await runAgent({
      provider,
      tools: catalog,
      db: t.db,
      storeId,
      runId,
      now: NOW,
      messages: [],
      userMessage: "Refund order 1042 but keep her license active.",
      approve: async (req) => {
        approvals.push(req.preview.summary);
        return "approved" as const;
      },
      emit: sink.emit,
    });
    await sink.flush();

    expect(result.status).toBe("finished");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toContain("$120.00");
    const refunds = await t.db
      .selectFrom("refunds")
      .innerJoin("payments", "payments.id", "refunds.payment_id")
      .innerJoin("orders", "orders.id", "payments.order_id")
      .select(["refunds.amount_cents", "refunds.pending_action_id"])
      .where("orders.number", "=", 1042)
      .where("refunds.store_id", "=", storeId)
      .execute();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.amount_cents).toBe(12000);
    expect(refunds[0]!.pending_action_id).not.toBeNull();
    const license = await t.db
      .selectFrom("licenses")
      .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
      .innerJoin("orders", "orders.id", "order_items.order_id")
      .select("licenses.status")
      .where("orders.number", "=", 1042)
      .where("licenses.store_id", "=", storeId)
      .executeTakeFirstOrThrow();
    expect(license.status).toBe("active");
  });
});
