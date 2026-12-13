/**
 * Demo sessions and stores (docs/API.md "Sessions and stores", D13). Each visitor gets a freshly
 * seeded store (asOf = today UTC) that expires after 24 hours; expired stores are purged whenever
 * a new demo store is created.
 */
import {
  countLiveDemoStores,
  isoDate,
  deleteDemoStore,
  getStoreInfo,
  purgeExpiredStores,
  seedStore,
} from "@deskhand/store";
import type { FastifyInstance } from "fastify";
import {
  clientAddress,
  currentSession,
  requireSession,
  SESSION_COOKIE,
  sessionFromRequest,
  setSessionCookie,
} from "../auth.js";
import type { AppContext } from "../context.js";
import { createMcpToken, createSession, moveSession } from "../db/tokens.js";
import { ApiError, notFound } from "../errors.js";

const HOUR_MS = 60 * 60 * 1000;
/**
 * New demo stores per client address, in a sliding one-hour window. In memory: right for the
 * single-instance demo; a restart forgets it, and the live-store cap below still holds. Kept per
 * app instance so tests with separate apps don't share counts.
 */
const creationsByApp = new WeakMap<AppContext, Map<string, number[]>>();

function checkDemoQuota(ctx: AppContext, ip: string) {
  let demoCreations = creationsByApp.get(ctx);
  if (!demoCreations) creationsByApp.set(ctx, (demoCreations = new Map()));
  const now = ctx.now().getTime();
  const recent = (demoCreations.get(ip) ?? []).filter((t) => now - t < HOUR_MS);
  if (recent.length >= ctx.config.demoStoresPerIpPerHour) {
    demoCreations.set(ip, recent);
    throw new ApiError("rate_limited", "Too many demo stores from this address. Try again in an hour.");
  }
  recent.push(now);
  demoCreations.set(ip, recent);
  if (demoCreations.size > 10_000) {
    for (const [key, times] of demoCreations) if (times.every((t) => now - t >= HOUR_MS)) demoCreations.delete(key);
  }
}

async function newDemoStore(ctx: AppContext, ip: string) {
  checkDemoQuota(ctx, ip);
  const now = ctx.now();
  await purgeExpiredStores(ctx.db, now);
  if ((await countLiveDemoStores(ctx.db, now)) >= ctx.config.maxLiveDemoStores) {
    throw new ApiError("rate_limited", "The demo is full right now. Try again later.");
  }
  const expiresAt = new Date(now.getTime() + ctx.config.storeTtlMs);
  const { storeId } = await seedStore(ctx.db, {
    asOf: isoDate(now),
    isDemo: true,
    expiresAt,
    // D19: the pricing-page experiment with simulated traffic, so the readout has numbers.
    experiment: true,
  });
  return { storeId, expiresAt };
}

async function storeView(ctx: AppContext, storeId: string) {
  const store = await getStoreInfo(ctx.db, storeId);
  if (!store) throw notFound("store");
  return {
    storeId: store.id,
    name: store.name,
    expiresAt: store.expiresAt?.toISOString() ?? null,
    // Demo stores get the "Try it" checklist. Read from the store row; a visitor cannot set it.
    isDemo: store.isDemo,
  };
}

export function publicSessionRoutes(ctx: AppContext) {
  return async (app: FastifyInstance) => {
    app.post("/api/demo", async (request, reply) => {
      const existing = await sessionFromRequest(ctx, request);
      if (existing) return reply.status(200).send(await storeView(ctx, existing.storeId));
      const { storeId, expiresAt } = await newDemoStore(ctx, clientAddress(ctx, request));
      const { token } = await createSession(ctx.db, { storeId, expiresAt });
      setSessionCookie(ctx, reply, token, expiresAt);
      return reply.status(201).send(await storeView(ctx, storeId));
    });
  };
}

export function sessionRoutes(ctx: AppContext) {
  return async (app: FastifyInstance) => {
    app.get("/api/session", async (request) => {
      const session = currentSession(request);
      return {
        ...(await storeView(ctx, session.storeId)),
        today: isoDate(ctx.now()),
        provider: { name: ctx.config.provider.provider, model: ctx.config.provider.model },
        limits: { runsPerHour: ctx.config.runsPerHour, dailySpendCapMicros: ctx.config.dailySpendCapMicros },
      };
    });

    app.post("/api/session/reset", async (request, reply) => {
      const session = currentSession(request);
      const old = session.storeId;
      await ctx.registry.stopStore(old);
      const { storeId, expiresAt } = await newDemoStore(ctx, clientAddress(ctx, request));
      await moveSession(ctx.db, session.id, { storeId, expiresAt });
      await deleteDemoStore(ctx.db, old);
      const token = request.cookies[SESSION_COOKIE];
      if (token) setSessionCookie(ctx, reply, token, expiresAt);
      return storeView(ctx, storeId);
    });

    app.post("/api/mcp-tokens", async (request, reply) => {
      const session = currentSession(request);
      // The token expires with the store (D10, D13).
      const { token, expiresAt } = await createMcpToken(ctx.db, {
        storeId: session.storeId,
        expiresAt: session.expiresAt,
      });
      return reply.status(201).send({
        token,
        url: `${request.protocol}://${request.host}/mcp`,
        expiresAt: expiresAt.toISOString(),
      });
    });
  };
}

export { requireSession };
