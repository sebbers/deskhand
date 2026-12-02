/** D13: every service answers not_found for ids that belong to another store. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  addNote,
  deactivateActivation,
  executeCancelSubscription,
  executeChangeSeats,
  executeIssueCredit,
  executeRefund,
  executeRevokeLicense,
  getCustomer,
  getLicense,
  getOrder,
  getSubscription,
  listOrders,
  listSupportMessages,
  previewCancelSubscription,
  previewChangeSeats,
  previewIssueCredit,
  previewRefund,
  previewRevokeLicense,
  resendReceipt,
  seedStore,
  findCustomers,
} from "../src/index.js";
import { AS_OF, NOW, orderIds, rowCounts } from "./helpers.js";

let t: TestDb;
let mine: string;
let theirs: Awaited<ReturnType<typeof orderIds>> & { activationId: string; subscriptionId: string };
beforeAll(async () => {
  t = await createTestDb();
  ({ storeId: mine } = await seedStore(t.db, { asOf: AS_OF, seed: 1 }));
  const other = await seedStore(t.db, { asOf: AS_OF, seed: 2, name: "Other store" });
  const ids = await orderIds(t.db, other.storeId, 1130);
  const act = await t.db
    .selectFrom("activations")
    .select("id")
    .where("license_id", "=", ids.licenseIds[0]!)
    .executeTakeFirstOrThrow();
  const sub = await orderIds(t.db, other.storeId, 1075);
  theirs = { ...ids, activationId: act.id, subscriptionId: sub.subscriptionIds[0]! };
  // Make the other store's order number unique so a number lookup can't hit it either.
  await t.db.updateTable("orders").set({ number: 9999 }).where("id", "=", ids.orderId).execute();
});
afterAll(async () => {
  await t.drop();
});

describe("D13 store isolation", () => {
  it("reads and writes with another store's ids are not_found and write nothing", async () => {
    const ctx = { db: t.db, storeId: mine, now: NOW, idempotencyKey: "iso" };
    const before = await rowCounts(t.db);
    const calls: [string, () => Promise<unknown>][] = [
      ["getCustomer", () => getCustomer(ctx, theirs.customerId)],
      ["getOrder by id", () => getOrder(ctx, theirs.orderId)],
      ["getOrder by number", () => getOrder(ctx, 9999)],
      ["listOrders", () => listOrders(ctx, { customerId: theirs.customerId })],
      ["getSubscription", () => getSubscription(ctx, theirs.subscriptionId)],
      ["getLicense", () => getLicense(ctx, { id: theirs.licenseIds[0]! })],
      ["getLicense by key", () => getLicense(ctx, { key: "FMT-0000-0000-0000" })],
      ["listSupportMessages", () => listSupportMessages(ctx, theirs.customerId, 5)],
      ["addNote", () => addNote(ctx, { customerId: theirs.customerId, order: null, body: "x", author: "agent" })],
      ["addNote order", () => addNote(ctx, { customerId: null, order: theirs.orderId, body: "x", author: "agent" })],
      ["resendReceipt", () => resendReceipt(ctx, { order: theirs.orderId })],
      ["deactivateActivation", () => deactivateActivation(ctx, { activationId: theirs.activationId })],
      ["previewRefund", () => previewRefund(ctx, { paymentId: theirs.paymentIds[0]!, amountCents: 1, reason: "x" })],
      ["executeRefund", () => executeRefund(ctx, { paymentId: theirs.paymentIds[0]!, amountCents: 1, reason: "x" })],
      ["previewRevoke", () => previewRevokeLicense(ctx, { licenseId: theirs.licenseIds[0]!, reason: "x" })],
      ["executeRevoke", () => executeRevokeLicense(ctx, { licenseId: theirs.licenseIds[0]!, reason: "x" })],
      ["previewCancel", () => previewCancelSubscription(ctx, { subscriptionId: theirs.subscriptionId, when: "now" })],
      ["executeCancel", () => executeCancelSubscription(ctx, { subscriptionId: theirs.subscriptionId, when: "now" })],
      ["previewCredit", () => previewIssueCredit(ctx, { customerId: theirs.customerId, amountCents: 1, reason: "x" })],
      ["executeCredit", () => executeIssueCredit(ctx, { customerId: theirs.customerId, amountCents: 1, reason: "x" })],
      ["previewSeats", () => previewChangeSeats(ctx, { licenseId: theirs.licenseIds[0]!, seats: 9 })],
      ["executeSeats", () => executeChangeSeats(ctx, { licenseId: theirs.licenseIds[0]!, seats: 9 })],
    ];
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toMatchObject({ code: "not_found" });
    }
    expect(await rowCounts(t.db)).toEqual(before);
  });

  it("searches only see this store", async () => {
    const ctx = { db: t.db, storeId: mine, now: NOW };
    expect((await findCustomers(ctx, "ada park")).items).toHaveLength(1);
    expect((await listOrders(ctx, { limit: 50 })).items.every((o) => o.number !== 9999)).toBe(true);
  });
});
