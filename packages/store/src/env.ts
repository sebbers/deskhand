/**
 * Loads the repository's .env file, if there is one, into process.env (Node's built-in loader).
 * Variables already set in the environment win, so `FOO=bar npm run ...` still overrides .env.
 * Called by the entry points (API server, MCP stdio, eval runner), never by library code or tests.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT_ENV = fileURLToPath(new URL("../../../.env", import.meta.url));

export function loadDotEnv(path = ROOT_ENV): boolean {
  if (!existsSync(path)) return false;
  process.loadEnvFile(path);
  return true;
}
