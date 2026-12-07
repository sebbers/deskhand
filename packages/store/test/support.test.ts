/**
 * The support desk services (Phase 3 step 1): message status (D16), replies with drafted and sent
 * text (D14, D15), idempotent sending (D3), store isolation (D13) and the agent level (D18).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  closeSupportMessage,
  executeReply,
  findCustomers,
  getAgentLevel,
  getCustomer,
  getSupportMessage,
  listSupportInbox,
  listSupportMessages,
  previewReply,
  seedStore,
  setAgentLevel,
} from "../src/index.js";
import { AS_OF, NOW, rowCounts } from "./helpers.js";

let t: TestDb;
let storeId: string;
let otherStoreId: string;
const ctx = (key = "k") => ({ db: t.db, storeId, now: NOW, idempotencyKey: key, actor: "staff" as const });

beforeAll(async () => {
  t = await createTestDb();
  ({ storeId } = await seedStore(t.db, { asOf: AS_OF }));
  ({ storeId: otherStoreId } = await seedStore(t.db, { asOf: AS_OF, seed: 2, name: "Other store" }));
});
afterAll(async () => {
  await t.drop();
});

/** The open fixture message from this customer (docs/SEED.md). */
async function fixtureMessage(email: string, store = storeId) {
  const c = (await findCustomers({ db: t.db, storeId: store, now: NOW }, email)).items[0]!;
  const list = await listSupportMessages({ db: t.db, storeId: store, now: NOW }, c.id, 20);
  return list.items.find((m) => m.status === "open")!;
}

const outbox = () => t.db.selectFrom("outbox_emails").selectAll().where("store_id", "=", storeId).execute();
type Counts = Record<string, number> & { outbox_emails: number; replies: number; handled: number };
const supportCounts = async (): Promise<Counts> => ({
  ...((await rowCounts(t.db)) as Record<string, number> & { outbox_emails: number }),
  replies: Number(
    (await t.db.selectFrom("support_replies").select(t.db.fn.countAll().as("c")).executeTakeFirstOrThrow()).c,
  ),
  handled: Number(
    (
      await t.db
        .selectFrom("support_messages")
        .select(t.db.fn.countAll().as("c"))
        .where("status", "<>", "open")
        .executeTakeFirstOrThrow()
    ).c,
  ),
});

describe("seeded support messages (D16)", () => {
  it("has open messages, answered ones with a stored reply, and the story fixtures stay open", async () => {
    const inbox = await listSupportInbox(ctx(), { limit: 100 });
    expect(inbox.items).toHaveLength(28);
    expect(inbox.counts.open + inbox.counts.answered + inbox.counts.closed).toBe(28);
    expect(inbox.counts.open).toBeGreaterThanOrEqual(4);
    expect(inbox.counts.answered).toBeGreaterThanOrEqual(1);

    for (const email of ["ada.park@example.com", "rafael.dunmore@example.com", "felix.brandt@example.com"]) {
      expect((await fixtureMessage(email)).status).toBe("open");
    }

    const answered = inbox.items.find((m) => m.status === "answered")!;
    expect(answered.answeredBy).toBe("staff");
    expect(answered.answeredAt).not.toBeNull();
    const full = await getSupportMessage(ctx(), answered.id);
    expect(full.replies).toHaveLength(1);
    expect(full.replies[0]).toMatchObject({ edited: false, sentBy: "staff", to: answered.customer.email });
    expect(full.replies[0]!.sentBody).toBe(full.replies[0]!.draftedBody);

    const onlyOpen = await listSupportInbox(ctx(), { status: "open", limit: 100 });
    expect(onlyOpen.items.every((m) => m.status === "open")).toBe(true);
    expect(onlyOpen.items).toHaveLength(inbox.counts.open);
  });

  it("every seed has at least one answered message", async () => {
    for (const seed of [3, 4, 5]) {
      const s = await seedStore(t.db, { asOf: AS_OF, seed });
      const inbox = await listSupportInbox({ db: t.db, storeId: s.storeId, now: NOW }, { limit: 100 });
      expect(inbox.counts.answered, `seed ${seed}`).toBeGreaterThanOrEqual(1);
      expect(inbox.counts.open, `seed ${seed}`).toBeGreaterThanOrEqual(4);
    }
  });

  it("get_customer and list_support_messages carry the status", async () => {
    const m = await fixtureMessage("ada.park@example.com");
    const customer = await getCustomer(ctx(), m.customer.id);
    expect(customer.supportMessages[0]).toMatchObject({ id: m.id, status: "open" });
  });
});

describe("reply to a customer", () => {
  it("D14: previewReply describes the reply (text, recipient, message) and writes nothing", async () => {
    const m = await fixtureMessage("rafael.dunmore@example.com");
    const before = await supportCounts();
    const p = await previewReply(ctx(), { messageId: m.id, body: "  Hi Rafael,\n\nWe're on it.\n\nFieldmark Type  " });
    expect(p.summary).toBe("Send a reply to Rafael Dunmore <rafael.dunmore@example.com>");
    expect(p.details).toMatchObject({
      customer: "Rafael Dunmore",
      customerEmail: "rafael.dunmore@example.com",
      messageId: m.id,
      messageSubject: "Two more seats for Saltgrass Grotesk?",
      replySubject: "Re: Two more seats for Saltgrass Grotesk?",
      replyBody: "Hi Rafael,\n\nWe're on it.\n\nFieldmark Type",
    });
    expect(await supportCounts()).toEqual(before);
    expect((await getSupportMessage(ctx(), m.id)).status).toBe("open");

    await expect(previewReply(ctx(), { messageId: m.id, body: "   " })).rejects.toMatchObject({ code: "invalid" });
    await expect(previewReply(ctx(), { messageId: m.id, body: "x".repeat(5001) })).rejects.toMatchObject({
      code: "invalid",
    });
  });

  it("D14/D15/D16: sending writes one outbox email, stores drafted and sent text, and marks the message answered", async () => {
    const m = await fixtureMessage("ada.park@example.com");
    const before = await supportCounts();
    const drafted = "Hi Ada,\n\nWe have your request about order 1042.\n\nFieldmark Type";
    const sent = "Hi Ada,\n\nWe have your request about order 1042 and will confirm tomorrow.\n\nFieldmark Type";
    const r = await executeReply(
      { ...ctx("reply-ada"), pendingActionId: null },
      { messageId: m.id, draftedBody: drafted, sentBody: sent },
    );
    expect(r).toMatchObject({
      messageId: m.id,
      to: "ada.park@example.com",
      subject: "Re: Refund for order 1042",
      edited: true,
      sentBody: sent,
      messageStatus: "answered",
    });

    const after = await supportCounts();
    expect(after.outbox_emails).toBe(before.outbox_emails + 1);
    expect(after.replies).toBe(before.replies + 1);
    expect(after.handled).toBe(before.handled + 1);
    // D15: the edited text is what lands in the outbox.
    const email = (await outbox()).find((e) => e.id === r.emailId)!;
    expect(email).toMatchObject({ to_email: "ada.park@example.com", subject: "Re: Refund for order 1042", body: sent });

    const full = await getSupportMessage(ctx(), m.id);
    expect(full).toMatchObject({ status: "answered", answeredBy: "staff", answeredAt: NOW.toISOString() });
    expect(full.replies).toHaveLength(1);
    expect(full.replies[0]).toMatchObject({ draftedBody: drafted, sentBody: sent, edited: true, sentBy: "staff" });
  });

  it("D3/D16: replaying the idempotency key sends nothing new; other input on the key is a conflict", async () => {
    const m = await fixtureMessage("felix.brandt@example.com");
    const body = "Hi Felix,\n\nWe're looking into the second charge.\n\nFieldmark Type";
    const input = { messageId: m.id, draftedBody: body, sentBody: body };
    const first = await executeReply(ctx("reply-felix"), input);
    expect(first.edited).toBe(false);
    const before = await supportCounts();
    const replay = await executeReply(ctx("reply-felix"), input);
    expect(replay).toEqual(first);
    expect(await supportCounts()).toEqual(before);
    await expect(executeReply(ctx("reply-felix"), { ...input, sentBody: "Something else" })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(await supportCounts()).toEqual(before);
  });

  it("D16: an answered message can't be answered again, previewed or closed", async () => {
    const m = (await listSupportInbox(ctx(), { status: "answered", limit: 1 })).items[0]!;
    const before = await supportCounts();
    await expect(previewReply(ctx(), { messageId: m.id, body: "Again" })).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("already answered") as string,
    });
    await expect(
      executeReply(ctx("second-reply"), { messageId: m.id, draftedBody: "Again", sentBody: "Again" }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(closeSupportMessage(ctx("close-answered"), { messageId: m.id })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(await supportCounts()).toEqual(before);
  });

  it("D16: two sends racing for one message send one email", async () => {
    const m = await fixtureMessage("rafael.dunmore@example.com");
    const before = await supportCounts();
    const body = "Hi Rafael,\n\nWe're on it.\n\nFieldmark Type";
    const results = await Promise.allSettled([
      executeReply(ctx("race-1"), { messageId: m.id, draftedBody: body, sentBody: body }),
      executeReply(ctx("race-2"), { messageId: m.id, draftedBody: body, sentBody: body }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({
      code: "invalid",
    });
    const after = await supportCounts();
    expect(after.outbox_emails).toBe(before.outbox_emails + 1);
    expect(after.replies).toBe(before.replies + 1);
  });
});

describe("close without a reply (D16)", () => {
  it("closes an open message once, writes no email, and a closed message can't be answered", async () => {
    const m = (await listSupportInbox(ctx(), { status: "open", limit: 100 })).items.at(-1)!;
    const before = await supportCounts();
    const r = await closeSupportMessage(ctx("close-1"), { messageId: m.id });
    expect(r).toEqual({ messageId: m.id, status: "closed", closedBy: "staff", closedAt: NOW.toISOString() });
    expect(await closeSupportMessage(ctx("close-1"), { messageId: m.id })).toEqual(r); // D3 replay
    const after = await supportCounts();
    expect(after.outbox_emails).toBe(before.outbox_emails);
    expect(after.replies).toBe(before.replies);
    expect(after.handled).toBe(before.handled + 1);
    expect(await getSupportMessage(ctx(), m.id)).toMatchObject({ status: "closed", closedBy: "staff", replies: [] });
    await expect(previewReply(ctx(), { messageId: m.id, body: "Hello" })).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("closed") as string,
    });
    await expect(closeSupportMessage(ctx("close-2"), { messageId: m.id })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("isolation (D13)", () => {
  it("another store's message is not found by every support service, and nothing is written", async () => {
    const theirs = await fixtureMessage("ada.park@example.com", otherStoreId);
    const before = await supportCounts();
    const body = { messageId: theirs.id, draftedBody: "x", sentBody: "x" };
    await expect(getSupportMessage(ctx(), theirs.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(previewReply(ctx(), { messageId: theirs.id, body: "x" })).rejects.toMatchObject({ code: "not_found" });
    await expect(executeReply(ctx("iso-reply"), body)).rejects.toMatchObject({ code: "not_found" });
    await expect(closeSupportMessage(ctx("iso-close"), { messageId: theirs.id })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(listSupportInbox(ctx(), { customerId: theirs.customer.id })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(getSupportMessage(ctx(), "not-a-uuid")).rejects.toMatchObject({ code: "not_found" });
    expect(await supportCounts()).toEqual(before);
    expect((await getSupportMessage({ db: t.db, storeId: otherStoreId, now: NOW }, theirs.id)).status).toBe("open");
  });
});

describe("agent level (D18)", () => {
  it("a new store starts at draft_only; the level is set per store", async () => {
    expect(await getAgentLevel(ctx())).toBe("draft_only");
    const explicit = await seedStore(t.db, { asOf: AS_OF, agentLevel: "actions_with_approval" });
    expect(await getAgentLevel({ db: t.db, storeId: explicit.storeId })).toBe("actions_with_approval");
    // A store row inserted without a level (the column default) is draft_only too.
    const bare = await t.db.insertInto("stores").values({ name: "Bare", expires_at: null }).returning("id").execute();
    expect(await getAgentLevel({ db: t.db, storeId: bare[0]!.id })).toBe("draft_only");

    expect(await setAgentLevel(ctx(), "actions_with_approval")).toEqual({ agentLevel: "actions_with_approval" });
    expect(await getAgentLevel(ctx())).toBe("actions_with_approval");
    expect(await getAgentLevel({ db: t.db, storeId: otherStoreId })).toBe("draft_only");
    // Switching back works (no stored first result in the way).
    expect(await setAgentLevel(ctx(), "draft_only")).toEqual({ agentLevel: "draft_only" });
    expect(await setAgentLevel(ctx(), "actions_with_approval")).toEqual({ agentLevel: "actions_with_approval" });
    await expect(setAgentLevel(ctx(), "everything" as "draft_only")).rejects.toMatchObject({ code: "invalid" });
    await expect(getAgentLevel({ db: t.db, storeId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
