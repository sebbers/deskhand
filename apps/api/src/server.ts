/**
 * The API server: npm run dev:api (watch) or npm start -w @deskhand/api.
 * Env: see config.ts and README (DATABASE_URL, PORT, APP_ORIGIN, DESKHAND_PROVIDER/MODEL, keys...).
 */
import { createDb, createPool, loadDotEnv, migrate } from "@deskhand/store";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { recoverInterruptedRuns } from "./runs/service.js";

async function main() {
  loadDotEnv();
  const config = loadConfig();
  await migrate(config.databaseUrl);
  const pool = createPool(config.databaseUrl);
  const db = createDb(pool);
  const app = await buildApp(config, { db });
  const recovered = await recoverInterruptedRuns(app.ctx);
  if (recovered) app.log.warn({ recovered }, "closed runs left unfinished by a previous process");

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
