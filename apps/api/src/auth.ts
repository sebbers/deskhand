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

export function setSessionCookie(ctx: AppContext, reply: FastifyReply, token: string, expiresAt: Date): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: ctx.config.nodeEnv === "production",
    path: "/",
    expires: expiresAt,
  });
}
