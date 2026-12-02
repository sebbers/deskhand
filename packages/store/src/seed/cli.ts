/**
 * npm run db:seed [-- --seed 7 --as-of 2026-12-01]
 * Migrates DATABASE_URL (default postgres://localhost:5434/deskhand), seeds one Fieldmark Type
 * store as of today (UTC) and prints its id.
 */
import { parseArgs } from "node:util";
import { createDb, createPool } from "../database.js";
import { migrate } from "../migrate.js";
import { seedStore } from "./index.js";

const { values } = parseArgs({
  options: { seed: { type: "string" }, "as-of": { type: "string" }, name: { type: "string" } },
});
const url = process.env.DATABASE_URL ?? "postgres://localhost:5434/deskhand";
const asOf = values["as-of"] ?? new Date().toISOString().slice(0, 10);
const seed = values.seed ? Number.parseInt(values.seed, 10) : 1;

await migrate(url);
const pool = createPool(url, 2);
try {
  const { storeId } = await seedStore(createDb(pool), { asOf, seed, ...(values.name ? { name: values.name } : {}) });
  console.log(storeId);
} finally {
  await pool.end();
}
