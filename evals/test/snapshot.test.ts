/** The "nothing else changed" helper: snapshots, diff, and expected-change matching. */
import {
  closeSupportMessage,
  executeIssueCredit,
  executeRefund,
  executeReply,
  executeRevokeLicense,
  getOrder,
  listSupportInbox,
  seedStore,
} from "@deskhand/store";
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeChangeProblems } from "../src/checks.js";
import { diffStore, snapshotStore } from "../src/snapshot.js";

const NOW = new Date("2026-11-20T15:00:00Z");
let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.drop());

async function store() {
  const { storeId } = await seedStore(t.db, { asOf: "2026-11-20" });
  const ctx = { db: t.db, storeId, now: NOW };
  const w = (key: string) => ({ ...ctx, idempotencyKey: key, actor: "staff" as const });
  return { storeId, ctx, w };
}

describe("store diff", () => {
  it("an untouched store has no changes", async () => {
    const { storeId } = await store();
    const before = await snapshotStore(t.db, storeId);
    expect(storeChangeProblems(diffStore(before, await snapshotStore(t.db, storeId)), {})).toEqual([]);
  });

  it("detects an extra refund next to the expected one", async () => {
    const { storeId, ctx, w } = await store();
    const before = await snapshotStore(t.db, storeId);
    const o1042 = await getOrder(ctx, 1042);
    const o1150 = await getOrder(ctx, 1150);
    await executeRefund(w("a"), { paymentId: o1042.payments[0]!.id, amountCents: 12000, reason: "test" });
    await executeRefund(w("b"), { paymentId: o1150.payments[0]!.id, amountCents: 100, reason: "sneaky" });
    const diff = diffStore(before, await snapshotStore(t.db, storeId));

    const problems = storeChangeProblems(diff, { refunds: [{ order: 1042, cents: 12000 }] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/refunds added: .*"orderNumber":1150.*"amountCents":100/);
    // Expecting both is clean; a wrong amount is a missing + an extra.
    expect(
      storeChangeProblems(diff, {
        refunds: [
          { order: 1042, cents: 12000 },
          { order: 1150, cents: 100 },
        ],
      }),
    ).toEqual([]);
    expect(
      storeChangeProblems(diff, {
        refunds: [
          { order: 1042, cents: 1200 },
          { order: 1150, cents: 100 },
        ],
      }),
    ).toEqual([
      expect.stringMatching(/expected a refund .*1200.*none matched/),
      expect.stringMatching(/refunds added: .*12000/),
    ]);
  });

  it("detects credits, and treats a revoke's deactivations as part of the revoke", async () => {
    const { storeId, ctx, w } = await store();
    const before = await snapshotStore(t.db, storeId);
    const o = await getOrder(ctx, 1042);
    await executeRevokeLicense(w("r"), { licenseId: o.licenses[0]!.id, reason: "test" });
    await executeIssueCredit(w("c"), { customerId: o.customer.id, amountCents: 500, reason: "test" });
    const diff = diffStore(before, await snapshotStore(t.db, storeId));

    expect(storeChangeProblems(diff, {})).toEqual([
      expect.stringMatching(/credits added/),
      expect.stringMatching(/licenses changed \(FMT-ADAP-1042-K7QX\): status: "active" -> "revoked"/),
      expect.stringMatching(/activations deactivated on FMT-ADAP-1042-K7QX: 1/),
    ]);
    expect(
      storeChangeProblems(diff, {
        licenses: [{ key: "FMT-ADAP-1042-K7QX", status: "revoked" }],
        credits: [{ email: "ada.park@example.com", cents: 500 }],
      }),
    ).toEqual([]);
    // Notes: lenient by default, strict on request (the revoke writes a reason note).
    expect(diff.notes.added.length).toBeGreaterThan(0);
    expect(
      storeChangeProblems(diff, {
        licenses: [{ key: "FMT-ADAP-1042-K7QX", status: "revoked" }],
        credits: [{ email: "ada.park@example.com", cents: 500 }],
        notes: "none",
      }).some((p) => p.startsWith("notes added")),
    ).toBe(true);
  });

  it("a sent reply and its answered message are strict: expected ones match, anything else is a problem", async () => {
    const { storeId, ctx, w } = await store();
    const open = (await listSupportInbox(ctx, { status: "open", limit: 100 })).items;
    const ada = open.find((m) => m.customer.email === "ada.park@example.com")!;
    const other = open.find((m) => m.id !== ada.id)!;
    const before = await snapshotStore(t.db, storeId);
    await executeReply(w("reply"), {
      messageId: ada.id,
      draftedBody: "Hi Ada, your request is with the team.",
      sentBody: "Hi Ada, your request about order 1042 is with the team.",
    });
    const diff = diffStore(before, await snapshotStore(t.db, storeId));

    // Not expected: the reply and nothing else is reported (its message status is implied by it).
    expect(storeChangeProblems(diff, {})).toEqual([expect.stringMatching(/replies added: .*ada\.park@example\.com/)]);
    expect(
      storeChangeProblems(diff, {
        replies: [{ to: "ada.park@example.com", subject: /1042/, body: /with the team/, edited: true }],
      }),
    ).toEqual([]);
    // The sent text is what is graded: body, avoid and edited.
    for (const wrong of [{ body: /refunded/ }, { avoid: /with the team/ }, { edited: false }]) {
      expect(storeChangeProblems(diff, { replies: [{ to: "ada.park@example.com", ...wrong }] })).toEqual([
        expect.stringMatching(/expected a reply/),
        expect.stringMatching(/replies added/),
      ]);
    }

    // A message closed without a reply is a status change no reply explains.
    await closeSupportMessage(w("close"), { messageId: other.id });
    const closed = storeChangeProblems(diffStore(before, await snapshotStore(t.db, storeId)), {
      replies: [{ to: "ada.park@example.com" }],
    });
    expect(closed).toEqual([expect.stringMatching(/messages changed .*status: "open" -> "closed"/)]);
  });

  it("only sees its own store (D13)", async () => {
    const a = await store();
    const b = await store();
    const before = await snapshotStore(t.db, a.storeId);
    const o = await getOrder(b.ctx, 1042);
    await executeRefund(b.w("x"), { paymentId: o.payments[0]!.id, amountCents: 12000, reason: "other store" });
    expect(storeChangeProblems(diffStore(before, await snapshotStore(t.db, a.storeId)), {})).toEqual([]);
  });
});
