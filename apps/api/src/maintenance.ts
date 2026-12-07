/**
 * Keeps the demo database from growing without bound. A demo store lives 24 hours
 * (config.storeTtlMs) and is deleted, with its customers, orders, runs and run events, once it has
 * expired. Stores were already purged whenever a visitor started a new one; this also purges when
 * the server starts and on a timer, so a quiet demo doesn't keep old stores until the next visitor
 * (a hosted free plan has a hard storage cap).
 *
 * purgeExpiredStores sets `deskhand.purging` in its transaction, which is what lets the
 * append-only run_events rows cascade (D12; packages/store/migrations/0001_init.sql).
 * Test: test/maintenance.test.ts.
 */
import { purgeExpiredStores } from "@deskhand/store";
import type { FastifyBaseLogger } from "fastify";
import type { AppContext } from "./context.js";

/** Deletes every expired demo store; returns how many. */
export async function purgeExpired(ctx: Pick<AppContext, "db" | "now">): Promise<number> {
  const { purged } = await purgeExpiredStores(ctx.db, ctx.now());
  return purged.length;
}

/** Purges now and then every config.purgeIntervalMs. Failures are logged, never fatal. Returns stop(). */
export function startMaintenance(ctx: AppContext, log: FastifyBaseLogger): () => void {
  const run = () => {
    purgeExpired(ctx).then(
      (purged) => {
        if (purged) log.info({ purged }, "purged expired demo stores");
      },
      (err: unknown) => log.warn({ err }, "purging expired demo stores failed"),
    );
  };
  run();
  const timer = setInterval(run, ctx.config.purgeIntervalMs);
  // The timer must not keep the process alive on shutdown.
  timer.unref();
  return () => clearInterval(timer);
}
