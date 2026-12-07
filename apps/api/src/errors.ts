/**
 * The API error shape (docs/API.md): { error: { code, message } }. StoreError codes map to HTTP
 * statuses; anything unexpected is a 500 with a generic message (details only in the server log).
 */
import { StoreError } from "@deskhand/store";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

export type ApiErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "limit"
  | "unauthenticated"
  | "rate_limited"
  | "spend_cap"
  | "forbidden"
  | "internal";

const STATUS: Record<ApiErrorCode, number> = {
  not_found: 404,
  invalid: 400,
  conflict: 409,
  limit: 422,
  unauthenticated: 401,
  rate_limited: 429,
  spend_cap: 429,
  forbidden: 403,
  internal: 500,
};

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
  get status() {
    return STATUS[this.code];
  }
}

export const notFound = (what: string) => new ApiError("not_found", `${what} not found`);

/** Parses with zod; a failure is a 400 `invalid` naming the fields. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const msg = r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
    throw new ApiError("invalid", msg);
  }
  return r.data;
}

/** Registered before the routes (Fastify applies it to routes registered after it in scope). */
export function registerErrorHandler(
  app: FastifyInstance,
  /** Tried first for a request no route matched (the built web app, static.ts); true = answered. */
  fallback?: (request: FastifyRequest, reply: FastifyReply) => Promise<boolean>,
): void {
  app.setErrorHandler((err: FastifyError | ApiError | StoreError | Error, request, reply) => {
    let code: ApiErrorCode;
    let message: string;
    if (err instanceof ApiError) {
      code = err.code;
      message = err.message;
    } else if (err instanceof StoreError) {
      code = err.code;
      message = err.message;
    } else if ("validation" in err && err.validation) {
      code = "invalid";
      message = err.message;
    } else if ("statusCode" in err && typeof err.statusCode === "number" && err.statusCode < 500) {
      // Fastify's own client errors (bad JSON, body too large, wrong content type).
      code = err.statusCode === 404 ? "not_found" : err.statusCode === 413 ? "limit" : "invalid";
      message = err.message;
      return reply.status(err.statusCode).send({ error: { code, message } });
    } else {
      request.log.error({ err }, "unhandled error");
      code = "internal";
      message = "Something went wrong.";
    }
    return reply.status(STATUS[code]).send({ error: { code, message } });
  });
  app.setNotFoundHandler(async (request, reply) => {
    if (fallback && (await fallback(request, reply))) return reply;
    return reply.status(404).send({ error: { code: "not_found", message: "no such route" } });
  });
}
