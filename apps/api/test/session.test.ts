/**
 * Demo sessions, store isolation (D13) and the read-only store routes.
 */
import { createRun } from "@deskhand/agent";
import { getStoreInfo, seedStore } from "@deskhand/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { demo, setup, type Harness } from "./helpers.js";

let h: Harness;
let a: { cookie: string; storeId: string };
let b: { cookie: string; storeId: string };

beforeAll(async () => {
  h = await setup();
  a = await demo(h.app);
  b = await demo(h.app);
});
afterAll(() => h.close());

const get = (cookie: string, url: string) => h.app.inject({ method: "GET", url, headers: { cookie } });

describe("sessions", () => {
  it("health needs no session", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/health" });
    expect(res.json()).toEqual({ ok: true });
  });

  it("POST /api/demo seeds a store, sets an httpOnly cookie, and returns the same store again", async () => {
    expect(a.storeId).not.toBe(b.storeId);
    const again = await h.app.inject({ method: "POST", url: "/api/demo", headers: { cookie: a.cookie } });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ storeId: a.storeId, name: "Fieldmark Type" });

    const fresh = await h.app.inject({ method: "POST", url: "/api/demo" });
    const cookie = fresh.cookies.find((c) => c.name === "dh_session")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    // Only the hash is stored.
    const rows = await h.t.db.selectFrom("sessions").select("token_hash").execute();
    expect(rows.some((r) => r.token_hash.toString("base64url") === cookie.value)).toBe(false);
  });

  it("GET /api/session describes the store; without a cookie it is 401", async () => {
    const res = await get(a.cookie, "/api/session");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      storeId: a.storeId,
      today: new Date().toISOString().slice(0, 10),
      provider: { name: "fake", model: "fake" },
      limits: { runsPerHour: 30, dailySpendCapMicros: null },
    });
    const anon = await h.app.inject({ method: "GET", url: "/api/session" });
    expect(anon.statusCode).toBe(401);
    expect(anon.json()).toEqual({ error: { code: "unauthenticated", message: expect.any(String) } });
    const bogus = await get("dh_session=nope", "/api/orders");
    expect(bogus.statusCode).toBe(401);
  });

  it("purges expired demo stores when a new demo store is created", async () => {
    const { storeId } = await seedStore(h.t.db, {
      asOf: "2026-11-01",
      isDemo: true,
      expiresAt: new Date(Date.now() - 1000),
    });
    await createRun(h.t.db, { storeId, source: "chat", provider: "fake", model: "fake" });
    await h.app.inject({ method: "POST", url: "/api/demo" });
    expect(await getStoreInfo(h.t.db, storeId)).toBeNull();
  });

  it("reset gives the session a new store and deletes the old one", async () => {
    const c = await demo(h.app);
    const res = await h.app.inject({ method: "POST", url: "/api/session/reset", headers: { cookie: c.cookie } });
    expect(res.statusCode).toBe(200);
    const next = res.json<{ storeId: string }>().storeId;
    expect(next).not.toBe(c.storeId);
    expect(await getStoreInfo(h.t.db, c.storeId)).toBeNull();
    expect((await get(c.cookie, "/api/session")).json()).toMatchObject({ storeId: next });
  });

  it("refuses state-changing requests from another origin", async () => {
    const res = await h.app.inject({
      method: "POST",
      url: "/api/session/reset",
      headers: { cookie: a.cookie, origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(403);
    const ok = await h.app.inject({
      method: "OPTIONS",
      url: "/api/runs",
      headers: { origin: h.config.appOrigin, "access-control-request-method": "POST" },
    });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe(h.config.appOrigin);
  });
});

describe("store isolation (D13)", () => {
  it("session B gets 404 for session A's order, customer, license, run and action", async () => {
    const order = (await get(a.cookie, "/api/orders/1042")).json<{
      id: string;
      customer: { id: string };
      licenses: { id: string; key: string }[];
    }>();
    expect((await get(b.cookie, `/api/orders/${order.id}`)).statusCode).toBe(404);
    expect((await get(b.cookie, `/api/customers/${order.customer.id}`)).statusCode).toBe(404);
    expect((await get(b.cookie, `/api/licenses/${order.licenses[0]!.id}`)).statusCode).toBe(404);
    expect((await get(b.cookie, `/api/orders?customerId=${order.customer.id}`)).statusCode).toBe(404);
    // The same fixture number exists in B's own store, but it's B's row.
    const own = (await get(b.cookie, "/api/orders/1042")).json<{ id: string }>();
    expect(own.id).not.toBe(order.id);

    const runId = await createRun(h.t.db, { storeId: a.storeId, source: "chat", provider: "fake", model: "fake" });
    expect((await get(b.cookie, `/api/runs/${runId}`)).statusCode).toBe(404);
    expect((await get(b.cookie, `/api/runs/${runId}/events`)).statusCode).toBe(404);
    const stop = await h.app.inject({ method: "POST", url: `/api/runs/${runId}/stop`, headers: { cookie: b.cookie } });
    expect(stop.statusCode).toBe(404);
    expect((await get(a.cookie, `/api/runs/${runId}`)).statusCode).toBe(200);

    const action = await h.t.db
      .insertInto("pending_actions")
      .values({
        store_id: a.storeId,
        run_id: runId,
        source: "chat",
        tool: "issue_credit",
        input: "{}",
        summary: "x",
        status: "pending",
        confirmation_token_hash: null,
        expires_at: new Date(Date.now() + 60_000),
        decided_at: null,
        decided_by: null,
        result: null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const approve = await h.app.inject({
      method: "POST",
      url: `/api/actions/${action.id}/approve`,
      headers: { cookie: b.cookie },
    });
    expect(approve.statusCode).toBe(404);
    expect((await get(b.cookie, "/api/actions")).json<{ items: unknown[] }>().items).toHaveLength(0);
  });
});

describe("store routes", () => {
  it("lists customers with counts and totals, paged by cursor", async () => {
    const first = (await get(a.cookie, "/api/customers?limit=25")).json<{
      items: { id: string; name: string; orderCount: number; totalSpentCents: number }[];
      nextCursor: string | null;
    }>();
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toBeTruthy();
    const seen = new Set(first.items.map((c) => c.id));
    let cursor = first.nextCursor;
    while (cursor) {
      const page = (await get(a.cookie, `/api/customers?limit=25&cursor=${cursor}`)).json<typeof first>();
      for (const c of page.items) {
        expect(seen.has(c.id)).toBe(false);
        seen.add(c.id);
      }
      cursor = page.nextCursor;
    }
    expect(seen.size).toBe(60);
    const ada = (await get(a.cookie, "/api/customers?q=ada.park")).json<typeof first>();
    expect(ada.items).toHaveLength(1);
    expect(ada.items[0]).toMatchObject({ name: "Ada Park", orderCount: 1, totalSpentCents: 12000 });
    expect((await get(a.cookie, "/api/customers?cursor=garbage")).statusCode).toBe(400);
  });

  it("lists orders newest first with flags, searchable by number or customer", async () => {
    type Orders = {
      items: {
        number: number;
        customer: { name: string };
        totalCents: number;
        createdAt: string;
        flags: { duplicateCharge: boolean; withinRefundWindow: boolean };
      }[];
      nextCursor: string | null;
    };
    const page = (await get(a.cookie, "/api/orders?limit=50")).json<Orders>();
    expect(page.items).toHaveLength(50);
    const times = page.items.map((o) => o.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
    let total = page.items.length;
    let cursor = page.nextCursor;
    while (cursor) {
      const next = (await get(a.cookie, `/api/orders?limit=50&cursor=${cursor}`)).json<Orders>();
      total += next.items.length;
      cursor = next.nextCursor;
    }
    expect(total).toBe(220);

    const dup = (await get(a.cookie, "/api/orders?q=1214")).json<Orders>();
    expect(dup.items[0]).toMatchObject({ number: 1214, flags: { duplicateCharge: true, withinRefundWindow: true } });
    const old = (await get(a.cookie, "/api/orders?q=1150")).json<Orders>();
    expect(old.items[0]!.flags.withinRefundWindow).toBe(false);
    const jordan = (await get(a.cookie, "/api/orders?q=jordan%20ellis")).json<Orders>();
    expect(jordan.items.map((o) => o.number).sort()).toEqual([1178, 1185]);
  });

  it("serves order, license, subscriptions and support messages", async () => {
    const order = (await get(a.cookie, "/api/orders/1042")).json<{ number: number; totalCents: number }>();
    expect(order).toMatchObject({ number: 1042, totalCents: 12000 });
    expect((await get(a.cookie, "/api/orders/999999")).statusCode).toBe(404);
    expect((await get(a.cookie, "/api/orders/abc")).statusCode).toBe(404);

    const lic = (await get(a.cookie, "/api/licenses/FMT-ADAP-1042-K7QX")).json<{ seats: number }>();
    expect(lic.seats).toBe(1);

    const subs = (await get(a.cookie, "/api/subscriptions?status=active")).json<{
      items: { status: string }[];
    }>();
    expect(subs.items.length).toBeGreaterThan(0);
    expect(subs.items.every((s) => s.status === "active")).toBe(true);
    expect((await get(a.cookie, "/api/subscriptions?status=bogus")).statusCode).toBe(400);

    const msgs = (await get(a.cookie, "/api/support-messages")).json<{ items: unknown[] }>();
    expect(msgs.items.length).toBeGreaterThan(0);
  });
});
