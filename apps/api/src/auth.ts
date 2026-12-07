/**
 * Demo sessions (D13): the httpOnly dh_session cookie maps to one store. Every /api route except
 * /api/demo and /api/health requires it, and every query below it uses the session's storeId.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "./context.js";
import { findSession, type SessionRow } from "./db/tokens.js";
import { ApiError } from "./errors.js";

export const SESSION_COOKIE = "dh_session";

declare module "fastify" {
  interface FastifyRequest {
    session: SessionRow | null;
  }
}

export async function sessionFromRequest(ctx: AppContext, request: FastifyRequest): Promise<SessionRow | null> {
  const token = request.cookies[SESSION_COOKIE];
  if (!token || token.length > 200) return null;
  return findSession(ctx.db, token, ctx.now());
}

/** preHandler for protected routes: sets request.session or answers 401. */
export function requireSession(ctx: AppContext) {
  return async (request: FastifyRequest) => {
    const session = await sessionFromRequest(ctx, request);
    if (!session) throw new ApiError("unauthenticated", "No demo session. POST /api/demo to start one.");
    request.session = session;
  };
}

export function currentSession(request: FastifyRequest): SessionRow {
  if (!request.session) throw new ApiError("unauthenticated", "No demo session.");
  return request.session;
}

/**
 * The client's address for per-address limits. Behind a platform proxy the socket address is the
 * proxy's, and X-Forwarded-For can be extended by the client; the platform's own header
 * (CLIENT_IP_HEADER, e.g. fly-client-ip) is set by the proxy and replaces anything the client sent.
 */
export function clientAddress(ctx: AppContext, request: FastifyRequest): string {
  const name = ctx.config.clientIpHeader;
  const raw = name ? request.headers[name] : undefined;
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value && value.length <= 64 ? value : request.ip;
}

export function setSessionCookie(ctx: AppContext, reply: FastifyReply, token: string, expiresAt: Date): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: ctx.config.nodeEnv === "production",
    path: "/",
    expires: expiresAt,
  });
}
