/**
 * Read-only admin pages (docs/API.md "Store data"). Every call goes through a store service with
 * the session's storeId (D13): an id from another store is 404. Customer-written text is returned
 * raw; the web app renders it as text.
 */
import {
  getCustomer,
  getLicense,
  getOrder,
  isUuid,
  listCustomersPage,
  listOrdersPage,
  listSubscriptionsPage,
  listSupportMessages,
  type StoreCtx,
} from "@deskhand/store";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { currentSession } from "../auth.js";
import type { AppContext } from "../context.js";
import { notFound, parse } from "../errors.js";

const limit = z.coerce.number().int().min(1).max(100).optional();
const text = z.string().max(200).optional();
const id = z.object({ id: z.string().max(200) });

export function storeRoutes(ctx: AppContext) {
  const storeCtx = (request: FastifyRequest): StoreCtx => ({
    db: ctx.db,
    storeId: currentSession(request).storeId,
    now: ctx.now(),
  });

  return async (app: FastifyInstance) => {
    app.get("/api/customers", async (request) => {
      const q = parse(z.object({ q: text, limit, cursor: text }), request.query);
      return listCustomersPage(storeCtx(request), q);
    });

    app.get("/api/customers/:id", async (request) => {
      const p = parse(id, request.params);
      return getCustomer(storeCtx(request), p.id);
    });

    app.get("/api/orders", async (request) => {
      const q = parse(z.object({ q: text, customerId: text, limit, cursor: text }), request.query);
      return listOrdersPage(storeCtx(request), q);
    });

    app.get("/api/orders/:number", async (request) => {
      const p = parse(z.object({ number: z.string().max(200) }), request.params);
      // The human number (1042) or the order uuid.
      if (/^\d{1,9}$/.test(p.number)) return getOrder(storeCtx(request), Number(p.number));
      if (isUuid(p.number)) return getOrder(storeCtx(request), p.number);
      throw notFound("order");
    });

    app.get("/api/subscriptions", async (request) => {
      const q = parse(
        z.object({ status: z.enum(["active", "canceled"]).optional(), limit, cursor: text }),
        request.query,
      );
      return listSubscriptionsPage(storeCtx(request), q);
    });

    app.get("/api/licenses/:idOrKey", async (request) => {
      const p = parse(z.object({ idOrKey: z.string().max(200) }), request.params);
      const ref = isUuid(p.idOrKey) ? { id: p.idOrKey } : { key: p.idOrKey };
      return getLicense(storeCtx(request), ref);
    });

    app.get("/api/support-messages", async (request) => {
      const q = parse(
        z.object({ customerId: text, limit: z.coerce.number().int().min(1).max(20).optional() }),
        request.query,
      );
      const r = await listSupportMessages(storeCtx(request), q.customerId || null, q.limit ?? 20);
      return { items: r.items, truncated: r.truncated };
    });
  };
}
