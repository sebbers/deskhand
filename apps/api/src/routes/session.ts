/**
 * Demo sessions and stores (docs/API.md "Sessions and stores", D13). Each visitor gets a freshly
 * seeded store (asOf = today UTC) that expires after 24 hours; expired stores are purged whenever
 * a new demo store is created.
 */
import { isoDate, deleteDemoStore, getStoreInfo, purgeExpiredStores, seedStore } from "@deskhand/store";
import type { FastifyInstance } from "fastify";
import { currentSession, requireSession, SESSION_COOKIE, sessionFromRequest, setSessionCookie } from "../auth.js";
import type { AppContext } from "../context.js";
import { createMcpToken, createSession, moveSession } from "../db/tokens.js";
import { notFound } from "../errors.js";

async function newDemoStore(ctx: AppContext) {
  const now = ctx.now();
  await purgeExpiredStores(ctx.db, now);
  const expiresAt = new Date(now.getTime() + ctx.config.storeTtlMs);
  const { storeId } = await seedStore(ctx.db, { asOf: isoDate(now), isDemo: true, expiresAt });
  return { storeId, expiresAt };
}

async function storeView(ctx: AppContext, storeId: string) {
  const store = await getStoreInfo(ctx.db, storeId);
  if (!store) throw notFound("store");
  return { storeId: store.id, name: store.name, expiresAt: store.expiresAt?.toISOString() ?? null };
}

export function publicSessionRoutes(ctx: AppContext) {
  return async (app: FastifyInstance) => {
    app.post("/api/demo", async (request, reply) => {
      const existing = await sessionFromRequest(ctx, request);
      if (existing) return reply.status(200).send(await storeView(ctx, existing.storeId));
      const { storeId, expiresAt } = await newDemoStore(ctx);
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
      const { storeId, expiresAt } = await newDemoStore(ctx);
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
