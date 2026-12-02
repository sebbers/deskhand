/** What every route and the MCP server share. Built once in buildApp. */
import type { Provider, ToolDef } from "@deskhand/agent";
import type { Database } from "@deskhand/store";
import type { Config } from "./config.js";
import type { RunRegistry } from "./runs/registry.js";

export interface AppContext {
  config: Config;
  db: Database;
  /** A fresh provider per run (the fake provider's script is per instance). */
  createProvider: () => Provider;
  /** The real clock in production; demo stores are seeded as of today. */
  now: () => Date;
  tools: readonly ToolDef[];
  registry: RunRegistry;
}
