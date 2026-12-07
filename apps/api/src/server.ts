/**
 * The API server: npm run dev:api (watch) or npm start -w @deskhand/api.
 * Env: see config.ts and README (DATABASE_URL, PORT, APP_ORIGIN, DESKHAND_PROVIDER/MODEL, keys...).
 * In production it also serves the built web app (WEB_DIST_DIR); see docs/DEPLOY.md.
 */
import { createDb, createPool, loadDotEnv, migrate } from "@deskhand/store";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { startMaintenance } from "./maintenance.js";
import { recoverInterruptedRuns } from "./runs/service.js";

async function main() {
  loadDotEnv();
  const config = loadConfig();
  // A release step may have migrated already (fly.toml release_command); then this is skipped.
  if (config.migrateOnStart) await migrate(config.migrateDatabaseUrl);
  // A hosted database drops idle connections when it suspends. The pool replaces them; the
  // listener keeps the "error" event from ending the process and leaves a line in the log.
  let reportPoolError: (err: Error) => void = () => {};
  const pool = createPool(config.databaseUrl, 10, (err) => reportPoolError(err));
  const db = createDb(pool);
  const app = await buildApp(config, { db });
  reportPoolError = (err) =>
    app.log.warn({ code: (err as { code?: string }).code }, "idle database connection dropped");
  const recovered = await recoverInterruptedRuns(app.ctx);
  if (recovered) app.log.warn({ recovered }, "closed runs left unfinished by a previous process");

  let stopMaintenance = () => {};
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    stopMaintenance();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: config.port, host: config.host });
  // Expired demo stores go now and then hourly, not only when the next visitor arrives.
  stopMaintenance = startMaintenance(app.ctx, app.log);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
