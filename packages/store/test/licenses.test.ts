import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../src/testing.js";
import {
  deactivateActivation,
  executeChangeSeats,
  executeRevokeLicense,
  getLicense,
  previewChangeSeats,
  previewRevokeLicense,
  seedStore,
  FIXTURE,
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

describe("change_seats", () => {
  it("can't go below active activations or stay the same; increasing is free", async () => {
    const lic = await getLicense(ctx(), { key: FIXTURE.seatsFull.licenseKey });
    const before = await rowCounts(t.db);
    await expect(previewChangeSeats(ctx(), { licenseId: lic.id, seats: 2 })).rejects.toMatchObject({ code: "invalid" });
    await expect(previewChangeSeats(ctx(), { licenseId: lic.id, seats: 3 })).rejects.toMatchObject({ code: "invalid" });
    await expect(previewChangeSeats(ctx(), { licenseId: lic.id, seats: 0 })).rejects.toMatchObject({ code: "invalid" });
    await expect(previewChangeSeats(ctx(), { licenseId: lic.id, seats: 101 })).rejects.toMatchObject({
      code: "invalid",
    });
    const p = await previewChangeSeats(ctx(), { licenseId: lic.id, seats: 5 });
    expect(p.details).toMatchObject({ fromSeats: 3, toSeats: 5, chargeCents: 0 });
    expect(await rowCounts(t.db)).toEqual(before);
    const r = await executeChangeSeats(ctx("s1"), { licenseId: lic.id, seats: 5 });
    expect(r).toMatchObject({ fromSeats: 3, seats: 5, seatsUsed: 3 });
    expect(await rowCounts(t.db)).toEqual({ ...before, idempotency_keys: before.idempotency_keys! + 1 });
  });

  it("deactivating an activation frees a seat so the license can shrink", async () => {
    const lic = await getLicense(ctx(), { key: FIXTURE.seatsFull.licenseKey });
    const r = await deactivateActivation(ctx("d1"), { activationId: lic.activeActivations[0]!.id });
    expect(r.seatsUsed).toBe(2);
    await expect(deactivateActivation(ctx("d2"), { activationId: lic.activeActivations[0]!.id })).rejects.toMatchObject(
      {
        code: "invalid",
      },
    );
    await executeChangeSeats(ctx("s2"), { licenseId: lic.id, seats: 2 });
    expect((await getLicense(ctx(), { id: lic.id })).seats).toBe(2);
  });
});

describe("revoke_license", () => {
  it("revokes, frees all seats, notes the reason; replay is idempotent; revoking again is invalid", async () => {
    const { licenseIds, orderId } = await orderIds(t.db, storeId, 1042);
    const licenseId = licenseIds[0]!;
    const before = await rowCounts(t.db);
    const p = await previewRevokeLicense(ctx(), { licenseId, reason: "refunded" });
    expect(p.summary).toMatch(/^Revoke license FMT-ADAP-1042-K7QX/);
    expect(await rowCounts(t.db)).toEqual(before);
    const r1 = await executeRevokeLicense(ctx("r1"), { licenseId, reason: "refunded" });
    const r2 = await executeRevokeLicense(ctx("r1"), { licenseId, reason: "refunded" });
    expect(r2).toEqual(r1);
    expect(r1).toMatchObject({ status: "revoked", activationsDeactivated: 1 });
    const l = await getLicense(ctx(), { id: licenseId });
    expect(l).toMatchObject({ status: "revoked", seatsUsed: 0 });
    const notes = await t.db.selectFrom("notes").select("body").where("order_id", "=", orderId).execute();
    expect(notes.map((n) => n.body)).toContain("License FMT-ADAP-1042-K7QX revoked: refunded");
    await expect(executeRevokeLicense(ctx("r2"), { licenseId, reason: "again" })).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/already revoked/),
    });
    await expect(previewChangeSeats(ctx(), { licenseId, seats: 4 })).rejects.toMatchObject({ code: "invalid" });
  });
});
