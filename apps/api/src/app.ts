/**
 * buildApp(config, deps): the Fastify app without listening, so tests can inject requests or
 * listen on port 0. server.ts wires the real database and provider.
 */
import cookie from "@fastify/cookie";
import { catalog, type Provider, type ToolDef } from "@deskhand/agent";
import type { Database } from "@deskhand/store";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { requireSession } from "./auth.js";
import type { Config } from "./config.js";
import type { AppContext } from "./context.js";
import { ApiError, registerErrorHandler } from "./errors.js";
import { mcpRoutes } from "./mcp/http.js";
import { providerFactory } from "./provider.js";
import { RunRegistry } from "./runs/registry.js";
import { staticFallback } from "./static.js";
import { actionRoutes } from "./routes/actions.js";
import { experimentRoutes } from "./routes/experiments.js";
import { runRoutes } from "./routes/runs.js";
import { publicSessionRoutes, sessionRoutes } from "./routes/session.js";
import { storeRoutes } from "./routes/store.js";

export interface AppDeps {
  db: Database;
  /** Defaults to createProvider(config.provider). Tests inject a fake provider here. */
  createProvider?: () => Provider;
  /** Defaults to the real clock. */
  now?: () => Date;
  tools?: readonly ToolDef[];
  /** Fastify logger option; defaults to info level (warn in tests) with secret headers redacted. */
  logger?: FastifyServerOptions["logger"];
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

declare module "fastify" {
  interface FastifyInstance {
    /** The shared context (database, registry, clock); tests read it. */
    ctx: AppContext;
  }
}

export async function buildApp(config: Config, deps: AppDeps): Promise<FastifyInstance> {
  const ctx: AppContext = {
    config,
    db: deps.db,
    createProvider: deps.createProvider ?? providerFactory(config.provider),
    now: deps.now ?? (() => new Date()),
    tools: deps.tools ?? catalog,
    registry: new RunRegistry(),
  };

  const app = Fastify({
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
    // D11: request bodies are never logged (Fastify's default serializers don't), and the headers
    // that carry sessions or keys are redacted if anything ever logs them.
    logger: deps.logger ?? {
      level: config.nodeEnv === "test" ? "warn" : "info",
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          'res.headers["set-cookie"]',
          "headers.authorization",
          "headers.cookie",
        ],
        censor: "[redacted]",
      },
    },
  });

  app.decorate("ctx", ctx);
  // Production: the built web app is the fallback for anything no route matched (static.ts).
  registerErrorHandler(app, config.webDistDir ? await staticFallback(config.webDistDir) : undefined);

  // The demo is public: every response says not to sniff types, not to be framed and not to leak
  // the URL; over https (production, behind the platform's proxy) browsers are told to stay on it.
  // Responses written straight to the socket (SSE, MCP) set their own headers.
  app.addHook("onSend", async (request, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "same-origin");
    reply.header("cross-origin-opener-policy", "same-origin");
    if (config.nodeEnv === "production" && request.protocol === "https") {
      reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
  });
  await app.register(cookie);
  app.decorateRequest("session", null);

  // The web app may call the API cross-origin in development; only APP_ORIGIN is allowed, with
  // credentials. State-changing requests from any other origin are refused (CSRF).
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin === config.appOrigin) {
      reply.header("access-control-allow-origin", origin);
      reply.header("access-control-allow-credentials", "true");
      reply.header("vary", "Origin");
      if (request.method === "OPTIONS") {
        reply
          .header("access-control-allow-methods", "GET, POST, OPTIONS")
          .header("access-control-allow-headers", "content-type, last-event-id")
          .header("access-control-max-age", "600");
        return reply.status(204).send();
      }
    }
    if (
      origin &&
      !SAFE_METHODS.has(request.method) &&
      request.url.startsWith("/api/") &&
      origin !== config.appOrigin &&
      origin !== `${request.protocol}://${request.host}`
    ) {
      throw new ApiError("forbidden", "Cross-origin request refused.");
    }
  });

  app.get("/api/health", async () => ({ ok: true }));
  await app.register(publicSessionRoutes(ctx));
  await app.register(async (scoped) => {
    scoped.addHook("preHandler", requireSession(ctx));
    await scoped.register(sessionRoutes(ctx));
    await scoped.register(storeRoutes(ctx));
    await scoped.register(runRoutes(ctx));
    await scoped.register(actionRoutes(ctx));
    await scoped.register(experimentRoutes(ctx));
  });
  await app.register(mcpRoutes(ctx));

  app.addHook("onClose", async () => {
    await ctx.registry.stopAll();
  });

  return app;
}
