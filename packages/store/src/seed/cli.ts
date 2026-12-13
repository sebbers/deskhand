/**
 * npm run db:seed [-- --seed 7 --as-of 2026-12-01 --agent-level actions_with_approval]
 * Migrates DATABASE_URL (default postgres://localhost:5434/deskhand), seeds one Fieldmark Type
 * store as of today (UTC) and prints its id. The store starts at agent level draft_only (D18)
 * unless --agent-level says otherwise. It gets the pricing-page experiment with simulated traffic (D19).
 */
import { parseArgs } from "node:util";
import { createDb, createPool } from "../database.js";
import { migrate } from "../migrate.js";
import { isAgentLevel } from "../services/support.js";
import { seedStore } from "./index.js";

const { values } = parseArgs({
  options: {
    seed: { type: "string" },
    "as-of": { type: "string" },
    name: { type: "string" },
    "agent-level": { type: "string" },
  },
});
const agentLevel = values["agent-level"];
if (agentLevel !== undefined && !isAgentLevel(agentLevel)) {
  console.error("--agent-level must be draft_only or actions_with_approval");
  process.exit(1);
}
const url = process.env.DATABASE_URL ?? "postgres://localhost:5434/deskhand";
const asOf = values["as-of"] ?? new Date().toISOString().slice(0, 10);
const seed = values.seed ? Number.parseInt(values.seed, 10) : 1;

await migrate(url);
const pool = createPool(url, 2);
try {
  const { storeId } = await seedStore(createDb(pool), {
    asOf,
    seed,
    ...(values.name ? { name: values.name } : {}),
    ...(agentLevel ? { agentLevel } : {}),
    experiment: true,
  });
  console.log(storeId);
} finally {
  await pool.end();
}
