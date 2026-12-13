/**
 * Experiments (D19) and the storefront preview they run on (docs/API.md "Experiments").
 *
 * - GET  /api/experiments                  every experiment in the store with its readout
 * - GET  /api/experiments/:key             one readout
 * - POST /api/experiments/:key/settings    the kill switch (status) and the traffic share; a staff
 *                                          setting through this API, like the agent level. No agent
 *                                          tool can change an experiment.
 * - POST /api/storefront/visit             renders a surface for a visitor: products and variants,
 *                                          recording the first exposure
 * - POST /api/storefront/checkout          a simulated purchase; the conversion event
 *
 * Every call is scoped to the session's store (D13). Tests: apps/api/test/experiments.test.ts.
 */
import {
  exposeUnit,
  getExperimentReadout,
  listExperiments,
  listStorefrontProducts,
  placeStorefrontOrder,
  setExperimentSettings,
  type StoreCtx,
} from "@deskhand/store";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { currentSession } from "../auth.js";
import type { AppContext } from "../context.js";
import { parse } from "../errors.js";

const experimentKey = z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) });
const unitId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/, "letters, digits, '-' or '_' (1-100)");

export function experimentRoutes(ctx: AppContext) {
  const storeCtx = (request: FastifyRequest): StoreCtx => ({
    db: ctx.db,
    storeId: currentSession(request).storeId,
    now: ctx.now(),
  });

  return async (app: FastifyInstance) => {
    app.get("/api/experiments", async (request) => {
      const sctx = storeCtx(request);
      const items = await listExperiments(sctx);
      return { items: await Promise.all(items.map((e) => getExperimentReadout(sctx, e.key))) };
    });

    app.get("/api/experiments/:key", async (request) => {
      const p = parse(experimentKey, request.params);
      return getExperimentReadout(storeCtx(request), p.key);
    });

    app.post("/api/experiments/:key/settings", async (request) => {
      const p = parse(experimentKey, request.params);
      const body = parse(
        z
          .object({
            status: z.enum(["running", "stopped"]).optional(),
            trafficPercent: z.number().int().min(0).max(100).optional(),
          })
          .refine((b) => b.status !== undefined || b.trafficPercent !== undefined, "status or trafficPercent"),
        request.body,
      );
      const sctx = storeCtx(request);
      await setExperimentSettings(sctx, p.key, body);
      return getExperimentReadout(sctx, p.key);
    });

    app.post("/api/storefront/visit", async (request) => {
      const body = parse(z.object({ unitId, surface: z.enum(["pricing_page"]) }), request.body);
      const sctx = storeCtx(request);
      const [products, assignments] = await Promise.all([
        listStorefrontProducts(sctx),
        exposeUnit(sctx, { surface: body.surface, unitId: body.unitId }),
      ]);
      return { products, assignments };
    });

    app.post("/api/storefront/checkout", async (request, reply) => {
      const body = parse(
        z.object({
          unitId,
          sku: z.string().min(1).max(40),
          customerName: z.string().min(1).max(100),
          customerEmail: z.string().min(3).max(200),
          idempotencyKey: z.string().min(1).max(180),
        }),
        request.body,
      );
      const result = await placeStorefrontOrder(
        { ...storeCtx(request), idempotencyKey: `storefront:${body.idempotencyKey}`, actor: "staff" },
        { sku: body.sku, customerName: body.customerName, customerEmail: body.customerEmail, unitId: body.unitId },
      );
      return reply.status(201).send(result);
    });
  };
}
