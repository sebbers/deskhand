import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  addNote,
  executeIssueCredit,
  formatCents,
  getCustomer,
  previewIssueCredit,
  resendReceipt,
  seedStore,
} from "../src/index.js";
import { AS_OF, NOW, orderIds, rowCounts } from "./helpers.js";

let t: TestDb;
let storeId: string;
const ctx = (key = "k") => ({ db: t.db, storeId, now: NOW, idempotencyKey: key });
beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF }));
});
afterAll(async () => {
  await t.drop();
});

describe("formatCents", () => {
  it("formats integer cents", () => {
    expect(formatCents(2400)).toBe("$24.00");
    expect(formatCents(123456)).toBe("$1,234.56");
    expect(formatCents(-50)).toBe("-$0.50");
    expect(formatCents(5, "JPY")).toBe("0.05 JPY");
    expect(() => formatCents(1.5)).toThrow();
  });
});

describe("issue_credit", () => {
  it("caps a credit at $500.00 and adds to the balance", async () => {
    const leon = await orderIds(t.db, storeId, 1170);
    await expect(
      previewIssueCredit(ctx(), { customerId: leon.customerId, amountCents: 50_001, reason: "too much" }),
    ).rejects.toMatchObject({ code: "limit" });
    const before = await rowCounts(t.db);
    const p = await previewIssueCredit(ctx(), { customerId: leon.customerId, amountCents: 1500, reason: "sorry" });
    expect(p.details).toMatchObject({ balanceBeforeCents: 2500, balanceAfterCents: 4000 });
    expect(await rowCounts(t.db)).toEqual(before);
    const r = await executeIssueCredit(ctx("c1"), { customerId: leon.customerId, amountCents: 1500, reason: "sorry" });
    expect(r.balanceCents).toBe(4000);
    expect((await getCustomer(ctx(), leon.customerId)).creditBalanceCents).toBe(4000);
  });
});

describe("safe writes", () => {
  it("add_note needs a target; the order must belong to the customer", async () => {
    const ada = await orderIds(t.db, storeId, 1042);
    const owen = await orderIds(t.db, storeId, 1075);
    await expect(
      addNote(ctx("n0"), { customerId: null, order: null, body: "x", author: "agent" }),
    ).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(
      addNote(ctx("n1"), { customerId: owen.customerId, order: 1042, body: "x", author: "agent" }),
    ).rejects.toMatchObject({ code: "invalid" });
    const r = await addNote(ctx("n2"), { customerId: null, order: 1042, body: "Called Ada.", author: "staff" });
    expect(r.orderNumber).toBe(1042);
    const note = await t.db.selectFrom("notes").selectAll().where("id", "=", r.noteId).executeTakeFirstOrThrow();
    expect(note).toMatchObject({ customer_id: ada.customerId, order_id: ada.orderId, author: "staff" });
  });

  it("resend_receipt queues one outbox email per key", async () => {
    const r = await resendReceipt(ctx("e1"), { order: 1042 });
    await resendReceipt(ctx("e1"), { order: 1042 });
    expect(r.to).toBe("ada.park@example.com");
    const mails = await t.db.selectFrom("outbox_emails").selectAll().where("store_id", "=", storeId).execute();
    expect(mails).toHaveLength(1);
    expect(mails[0]!.body).toContain("Total: $120.00");
  });
});
