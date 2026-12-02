/**
 * POST /mcp: MCP over Streamable HTTP, stateless (a fresh server + transport per request, JSON
 * responses). Auth is a bearer token from POST /api/mcp-tokens; only its hash is stored, and it
 * scopes every tool to one store (D10, D13).
 */
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.js";
import { findMcpTokenStore } from "../db/tokens.js";
import { createMcpServer } from "./server.js";

export function mcpRoutes(ctx: AppContext) {
  return async (app: FastifyInstance) => {
    app.post("/mcp", async (request, reply) => {
      const auth = request.headers.authorization ?? "";
      const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(auth);
      const storeId = match ? await findMcpTokenStore(ctx.db, match[1]!, ctx.now()) : null;
      if (!storeId) {
        return reply
          .status(401)
          .header("www-authenticate", 'Bearer realm="deskhand"')
          .send({
            jsonrpc: "2.0",
            error: { code: -32001, message: "Missing or invalid bearer token. Create one with POST /api/mcp-tokens." },
            id: null,
          });
      }

      const server = createMcpServer({ db: ctx.db, storeId, tools: ctx.tools, now: ctx.now });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      reply.hijack();
      reply.raw.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    });

    // Stateless server: no standalone SSE stream and no sessions to delete.
    const notAllowed = async (_request: unknown, reply: import("fastify").FastifyReply) =>
      reply
        .status(405)
        .header("allow", "POST")
        .send({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
    app.get("/mcp", notAllowed);
    app.delete("/mcp", notAllowed);
  };
}
