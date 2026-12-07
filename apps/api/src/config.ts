/**
 * Configuration from the environment, validated with zod at startup. API keys are read by the
 * provider adapters from the environment and never pass through here or into logs (D11).
 */
import { providerConfigFromEnv, spendCapFromEnv, type ProviderConfig } from "@deskhand/agent";
import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

/** A flag that is on unless it is set to false/0. */
const boolDefaultTrue = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v !== "false" && v !== "0");

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1).default("postgres://localhost:5434/deskhand"),
  MIGRATE_DATABASE_URL: z.string().optional(),
  MIGRATE_ON_START: boolDefaultTrue,
  WEB_DIST_DIR: z.string().optional(),
  CLIENT_IP_HEADER: z
    .string()
    .regex(/^[A-Za-z0-9-]*$/)
    .optional(),
  PURGE_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(60),
  PORT: z.coerce.number().int().min(0).max(65535).default(8280),
  HOST: z.string().min(1).default("127.0.0.1"),
  APP_ORIGIN: z.url().default("http://localhost:5290"),
  RUNS_PER_HOUR: z.coerce.number().int().min(1).default(30),
  DEMO_STORES_PER_IP_PER_HOUR: z.coerce.number().int().min(1).default(5),
  MAX_LIVE_DEMO_STORES: z.coerce.number().int().min(1).default(500),
  TRUST_PROXY: bool,
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  DESKHAND_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).optional(),
  DESKHAND_MAX_TURNS: z.coerce.number().int().min(1).max(50).optional(),
});

export interface Config {
  databaseUrl: string;
  /**
   * The connection migrations use. They hold a session-level advisory lock, which needs a direct
   * connection; set MIGRATE_DATABASE_URL when DATABASE_URL points at a transaction-mode pooler.
   */
  migrateDatabaseUrl: string;
  /** Migrate when the server starts (default). Off when a release step has already done it. */
  migrateOnStart: boolean;
  /**
   * The built web app (apps/web/dist) to serve from this server, so the app and its API share one
   * origin in production. Unset in development and tests: Vite serves the web app there.
   */
  webDistDir: string | null;
  /**
   * A request header that carries the client's address, set by the platform's proxy and not by
   * the client (Fly: fly-client-ip). The demo-store quota is counted per address; without this it
   * uses the socket address (or X-Forwarded-For when TRUST_PROXY is on, which a client can extend).
   */
  clientIpHeader: string | null;
  /** How often expired demo stores are purged while the server runs. */
  purgeIntervalMs: number;
  port: number;
  host: string;
  /** The web app's origin: CORS and the Origin check on state-changing requests. */
  appOrigin: string;
  runsPerHour: number;
  trustProxy: boolean;
  nodeEnv: "development" | "production" | "test";
  provider: ProviderConfig;
  /** D9 daily cap in micro-dollars; null = no cap. */
  dailySpendCapMicros: number | null;
  maxOutputTokens?: number;
  maxTurns?: number;
  /** Demo stores live this long (docs/API.md: 24 hours). */
  storeTtlMs: number;
  /** New demo stores one client address may create per hour (POST /api/demo and reset). */
  demoStoresPerIpPerHour: number;
  /** Live (unexpired) demo stores across everyone; past this, new visitors wait. */
  maxLiveDemoStores: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Only names and messages, never values (a value could be a secret).
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid configuration: ${issues}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    migrateDatabaseUrl: e.MIGRATE_DATABASE_URL || e.DATABASE_URL,
    migrateOnStart: e.MIGRATE_ON_START,
    webDistDir: e.WEB_DIST_DIR || null,
    clientIpHeader: e.CLIENT_IP_HEADER ? e.CLIENT_IP_HEADER.toLowerCase() : null,
    purgeIntervalMs: e.PURGE_INTERVAL_MINUTES * 60 * 1000,
    port: e.PORT,
    host: e.HOST,
    appOrigin: new URL(e.APP_ORIGIN).origin,
    runsPerHour: e.RUNS_PER_HOUR,
    trustProxy: e.TRUST_PROXY,
    nodeEnv: e.NODE_ENV,
    provider: providerConfigFromEnv(env),
    dailySpendCapMicros: spendCapFromEnv(env),
    maxOutputTokens: e.DESKHAND_MAX_OUTPUT_TOKENS,
    maxTurns: e.DESKHAND_MAX_TURNS,
    storeTtlMs: 24 * 60 * 60 * 1000,
    demoStoresPerIpPerHour: e.DEMO_STORES_PER_IP_PER_HOUR,
    maxLiveDemoStores: e.MAX_LIVE_DEMO_STORES,
  };
}
