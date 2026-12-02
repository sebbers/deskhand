/**
 * MCP over stdio for local hosts (Claude Desktop, IDEs):
 *   npm run mcp -w @deskhand/api -- --store <storeId>
 * stdout carries the protocol only: every log line goes to stderr. DATABASE_URL picks the database
 * (default postgres://localhost:5434/deskhand). Guarded tools still need confirm_action (D10).
 */
import { parseArgs } from "node:util";
import { catalog } from "@deskhand/agent";
import { createDb, createPool, getStoreInfo, isUuid, loadDotEnv } from "@deskhand/store";

loadDotEnv();
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";

const log = (msg: string) => process.stderr.write(`[deskhand-mcp] ${msg}\n`);

async function main() {
  const { values } = parseArgs({ options: { store: { type: "string" } }, strict: true });
  const storeId = values.store;
  if (!storeId || !isUuid(storeId)) {
    log("usage: npm run mcp -w @deskhand/api -- --store <storeId>");
    process.exit(2);
  }
  const pool = createPool(process.env.DATABASE_URL ?? "postgres://localhost:5434/deskhand", 5);
  const db = createDb(pool);
  const store = await getStoreInfo(db, storeId);
  if (!store) {
    log(`no store ${storeId} in this database`);
    await pool.end();
    process.exit(1);
  }
  const server = createMcpServer({ db, storeId, tools: catalog, now: () => new Date() });
  await server.connect(new StdioServerTransport());
  log(`serving store "${store.name}" (${storeId}) over stdio`);
  const shutdown = async () => {
    await server.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  process.stdin.on("close", () => void shutdown());
}

main().catch((err: unknown) => {
  log(`failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
