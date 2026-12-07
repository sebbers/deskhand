/**
 * Test harness: a fresh database per file, the real app with a fake provider injected (never a
 * real model API), and small helpers for cookies, polling and SSE.
 */
import { fakeProvider, type FakeTurn, type Provider } from "@deskhand/agent";
import type { AgentLevel } from "@deskhand/store";
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";

export interface Harness {
  t: TestDb;
  app: FastifyInstance;
  config: Config;
  /** Scripts for the next runs, one per run, in order. Empty -> a one-line reply. */
  scripts: FakeTurn[][];
  /** Providers handed out, in order (inspect .requests). */
  providers: ReturnType<typeof fakeProvider>[];
  close: () => Promise<void>;
}

export async function setup(overrides: Partial<Config> = {}): Promise<Harness> {
  const t = await createTestDb();
  const config = {
    ...loadConfig({ NODE_ENV: "test", DESKHAND_PROVIDER: "fake", DATABASE_URL: t.url }),
    demoStoresPerIpPerHour: 1000,
    ...overrides,
  };
  const scripts: FakeTurn[][] = [];
  const providers: ReturnType<typeof fakeProvider>[] = [];
  const app = await buildApp(config, {
    db: t.db,
    createProvider: (): Provider => {
      const p = fakeProvider(scripts.shift() ?? [{ text: "Hello from the fake provider." }]);
      providers.push(p);
      return p;
    },
  });
  await app.ready();
  return {
    t,
    app,
    config,
    scripts,
    providers,
    close: async () => {
      await app.close();
      await t.drop();
    },
  };
}

/**
 * POST /api/demo and return the session cookie header value. A new demo store starts at agent
 * level draft_only (D18). Most tests here exercise refunds and other guarded tools, so the helper
 * moves the store to actions_with_approval through the settings route; pass "draft_only" to keep
 * the default.
 */
export async function demo(
  app: FastifyInstance,
  agentLevel: AgentLevel = "actions_with_approval",
): Promise<{ cookie: string; storeId: string }> {
  const res = await app.inject({ method: "POST", url: "/api/demo" });
  if (res.statusCode !== 201) throw new Error(`demo failed: ${res.statusCode} ${res.body}`);
  const set = res.cookies.find((c) => c.name === "dh_session");
  if (!set) throw new Error("no dh_session cookie");
  const cookie = `dh_session=${set.value}`;
  if (agentLevel !== "draft_only") {
    const level = await app.inject({
      method: "POST",
      url: "/api/settings/agent-level",
      headers: { cookie },
      payload: { agentLevel },
    });
    if (level.statusCode !== 200) throw new Error(`setting the agent level failed: ${level.statusCode} ${level.body}`);
  }
  return { cookie, storeId: res.json<{ storeId: string }>().storeId };
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}

export interface SseEvent {
  id: number | null;
  event: string;
  data: Record<string, unknown>;
}

/** Reads an SSE response until the server closes it. */
export async function readSse(res: Response): Promise<SseEvent[]> {
  const text = await res.text();
  const events: SseEvent[] = [];
  for (const chunk of text.split("\n\n")) {
    if (!chunk.trim() || chunk.startsWith(":")) continue;
    let id: number | null = null;
    let event = "message";
    let data = "";
    for (const line of chunk.split("\n")) {
      if (line.startsWith("id: ")) id = Number(line.slice(4));
      else if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data += line.slice(6);
    }
    events.push({ id, event, data: JSON.parse(data) as Record<string, unknown> });
  }
  return events;
}

export async function listen(app: FastifyInstance): Promise<string> {
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return address;
}
