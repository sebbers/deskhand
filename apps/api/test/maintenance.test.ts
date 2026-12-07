/**
 * Demo store expiry (docs/DEPLOY.md "Storage"): an expired demo store is deleted with everything
 * in it, including its runs and their append-only events, by the startup/timer purge and not only
 * when the next visitor arrives. Live stores are kept.
 */
import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { purgeExpired, startMaintenance } from "../src/maintenance.js";
import { demo, setup, waitFor, type Harness } from "./helpers.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function finishedRun(cookie: string) {
  const res = await h!.app.inject({
    method: "POST",
    url: "/api/runs",
    headers: { cookie },
    payload: { message: "Say hi", conversationId: null },
  });
  expect(res.statusCode).toBe(202);
  const { runId } = res.json<{ runId: string }>();
  await waitFor(async () => {
    const run = await h!.app.inject({ method: "GET", url: `/api/runs/${runId}`, headers: { cookie } });
    return run.json<{ run: { status: string } }>().run.status === "finished";
  });
  return runId;
}

const count = async (table: "stores" | "runs" | "customers" | "orders" | "sessions", storeId: string) => {
  const column = table === "stores" ? "id" : "store_id";
  const row = await h!.t.db
    .selectFrom(table)
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(column, "=", storeId)
    .executeTakeFirstOrThrow();
  return Number(row.n);
};
const events = async (runId: string) =>
  Number(
    (
      await h!.t.db
        .selectFrom("run_events")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("run_id", "=", runId)
        .executeTakeFirstOrThrow()
    ).n,
  );
const expire = (storeId: string) =>
  h!.t.db
    .updateTable("stores")
    .set({ expires_at: new Date(Date.now() - 60_000) })
    .where("id", "=", storeId)
    .execute();

describe("expired demo stores", () => {
  it("are deleted with their runs and run events; a live store and its data stay", async () => {
    h = await setup();
    const old = await demo(h.app);
    const live = await demo(h.app);
    const oldRun = await finishedRun(old.cookie);
    const liveRun = await finishedRun(live.cookie);
    expect(await events(oldRun)).toBeGreaterThan(0);
    expect(await count("orders", old.storeId)).toBeGreaterThan(0);

    // D12: run events are append-only. Outside the purge, deleting them is refused.
    await expect(sql`delete from run_events where run_id = ${oldRun}`.execute(h.t.db)).rejects.toThrow(/append-only/);
    expect(await purgeExpired(h.app.ctx)).toBe(0);

    await expire(old.storeId);
    expect(await purgeExpired(h.app.ctx)).toBe(1);
    for (const table of ["stores", "runs", "customers", "orders", "sessions"] as const) {
      expect(await count(table, old.storeId), table).toBe(0);
    }
    expect(await events(oldRun)).toBe(0);

    expect(await count("stores", live.storeId)).toBe(1);
    expect(await count("orders", live.storeId)).toBeGreaterThan(0);
    expect(await events(liveRun)).toBeGreaterThan(0);
    // The expired visitor's cookie no longer opens anything.
    const gone = await h.app.inject({ method: "GET", url: "/api/session", headers: { cookie: old.cookie } });
    expect(gone.statusCode).toBe(401);
  });

  it("the maintenance timer purges at startup and again on its interval, without a new visitor", async () => {
    h = await setup({ purgeIntervalMs: 40 });
    const first = await demo(h.app);
    await finishedRun(first.cookie);
    await expire(first.storeId);
    const stop = startMaintenance(h.app.ctx, h.app.log);
    try {
      await waitFor(async () => (await count("stores", first.storeId)) === 0);
      // Expires after startup: the next tick takes it.
      const second = await demo(h.app);
      await expire(second.storeId);
      await waitFor(async () => (await count("stores", second.storeId)) === 0);
    } finally {
      stop();
    }
  });
});
