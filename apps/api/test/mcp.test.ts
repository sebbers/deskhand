/**
 * MCP (D7, D10, D13): the catalog over Streamable HTTP with a bearer token, guarded tools that
 * only propose, confirm_action executing exactly once, and stores kept apart.
 */
import { catalog } from "@deskhand/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMcpServer, mcpIdempotencyKey } from "../src/mcp/server.js";
import { demo, listen, setup, type Harness } from "./helpers.js";

let h: Harness;
let base: string;
let a: { cookie: string; storeId: string };
let b: { cookie: string; storeId: string };
const clients: Client[] = [];

beforeAll(async () => {
  h = await setup();
  base = await listen(h.app);
  a = await demo(h.app);
  b = await demo(h.app);
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => undefined);
  await h.close();
});

async function token(cookie: string) {
  const res = await h.app.inject({ method: "POST", url: "/api/mcp-tokens", headers: { cookie } });
  expect(res.statusCode).toBe(201);
  return res.json<{ token: string; url: string }>();
}

async function httpClient(bearer: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
  });
  await client.connect(transport);
  clients.push(client);
  return client;
}

type Result = { content: { type: string; text: string }[]; isError?: boolean };
const body = (r: unknown) => JSON.parse((r as Result).content[0]!.text) as Record<string, unknown>;

async function refunds1042(storeId: string) {
  return h.t.db
    .selectFrom("refunds")
    .innerJoin("payments", "payments.id", "refunds.payment_id")
    .innerJoin("orders", "orders.id", "payments.order_id")
    .select(["refunds.amount_cents"])
    .where("orders.number", "=", 1042)
    .where("refunds.store_id", "=", storeId)
    .execute();
}

describe("MCP over HTTP", () => {
  it("needs a bearer token", async () => {
    const none = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(none.status).toBe(401);
    const wrong = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + "x".repeat(43),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(wrong.status).toBe(401);
  });

  it("returns the token once with the MCP url, storing only its hash", async () => {
    const t = await token(a.cookie);
    // Built from the request (inject uses localhost:80; behind a proxy set TRUST_PROXY).
    expect(t.url).toBe("http://localhost:80/mcp");
    const rows = await h.t.db.selectFrom("mcp_tokens").select("token_hash").execute();
    expect(rows.some((r) => r.token_hash.toString("base64url") === t.token)).toBe(false);
  });

  it("lists the catalog plus confirm_action and cancel_action, with annotations", async () => {
    const client = await httpClient((await token(a.cookie)).token);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual([...catalog.map((t) => t.name), "confirm_action", "cancel_action"]);
    const getOrder = tools.find((t) => t.name === "get_order")!;
    expect(getOrder.description).toBe(catalog.find((t) => t.name === "get_order")!.description);
    expect(getOrder.annotations?.readOnlyHint).toBe(true);
    expect(getOrder.inputSchema.properties).toHaveProperty("orderNumber");
    expect(tools.find((t) => t.name === "confirm_action")!.annotations?.destructiveHint).toBe(true);
  });

  it("calls a read tool scoped to the token's store", async () => {
    const client = await httpClient((await token(a.cookie)).token);
    const r = await client.callTool({ name: "get_order", arguments: { orderNumber: 1042 } });
    expect(r.isError).toBeFalsy();
    const order = body(r);
    expect(order.number).toBe(1042);
    // Customer text stays marked as untrusted (D6).
    expect(JSON.stringify(order)).toContain("untrusted_customer_text");
    const bad = await client.callTool({ name: "get_order", arguments: { orderNumber: "x" } });
    expect(bad.isError).toBe(true);
  });

  it("a guarded tool only proposes; confirm_action executes it exactly once", async () => {
    const client = await httpClient((await token(a.cookie)).token);
    const order = body(await client.callTool({ name: "get_order", arguments: { orderNumber: 1042 } })) as {
      payments: { id: string }[];
    };
    const proposed = body(
      await client.callTool({
        name: "refund_payment",
        arguments: { paymentId: order.payments[0]!.id, amountCents: 12000, reason: "Customer asked" },
      }),
    );
    expect(proposed).toMatchObject({ status: "pending_approval", summary: expect.stringContaining("$120.00") });
    expect(typeof proposed.confirmationToken).toBe("string");
    expect(await refunds1042(a.storeId)).toHaveLength(0);

    // The proposal shows in the web UI's approvals list.
    const list = await h.app.inject({
      method: "GET",
      url: "/api/actions?status=pending",
      headers: { cookie: a.cookie },
    });
    expect(list.json<{ items: { id: string; source: string }[] }>().items).toContainEqual(
      expect.objectContaining({ id: proposed.actionId, source: "mcp" }),
    );

    const confirmed = await client.callTool({
      name: "confirm_action",
      arguments: { confirmationToken: proposed.confirmationToken },
    });
    expect(confirmed.isError).toBeFalsy();
    expect(body(confirmed)).toMatchObject({ actionId: proposed.actionId, status: "executed" });
    const again = await client.callTool({
      name: "confirm_action",
      arguments: { confirmationToken: proposed.confirmationToken },
    });
    expect(again.isError).toBe(true);
    expect(body(again)).toMatchObject({ error: { code: "conflict" } });
    expect(await refunds1042(a.storeId)).toEqual([{ amount_cents: 12000 }]);
  });

  it("D6: the preview a guarded tool returns wraps customer-written text; the approval card keeps it plain", async () => {
    const client = await httpClient((await token(b.cookie)).token);
    const order = body(await client.callTool({ name: "get_order", arguments: { orderNumber: 1214 } })) as {
      payments: { id: string }[];
    };
    const proposed = body(
      await client.callTool({
        name: "refund_payment",
        arguments: { paymentId: order.payments[1]!.id, amountCents: 4800, reason: "Duplicate charge" },
      }),
    ) as { actionId: string; summary: string; details: Record<string, unknown> };
    // To the host's model: the name only inside the wrapper, and a pointer to it in the summary.
    expect(proposed.details.customer).toEqual({ untrusted_customer_text: "Felix Brandt" });
    expect(proposed.summary).toContain("[details.customer]");
    expect(proposed.summary).toContain("$48.00");
    expect(proposed.summary).not.toContain("Felix");
    expect(proposed.details.customerEmail).toBe("felix.brandt@example.com");

    // To staff in the web UI: the same action, as before.
    const list = await h.app.inject({
      method: "GET",
      url: "/api/actions?status=pending",
      headers: { cookie: b.cookie },
    });
    const card = list
      .json<{ items: { id: string; summary: string; details: Record<string, unknown> }[] }>()
      .items.find((x) => x.id === proposed.actionId)!;
    expect(card.summary).toContain("Felix Brandt");
    expect(card.details.customer).toBe("Felix Brandt");
    await client.callTool({ name: "cancel_action", arguments: { actionId: proposed.actionId } });
  });

  it("cancel_action declines a proposal; it can't be confirmed afterwards", async () => {
    const client = await httpClient((await token(a.cookie)).token);
    const cust = body(await client.callTool({ name: "find_customers", arguments: { query: "leon", limit: null } })) as {
      items: { id: string }[];
    };
    const proposed = body(
      await client.callTool({
        name: "issue_credit",
        arguments: { customerId: cust.items[0]!.id, amountCents: 500, reason: "Sorry" },
      }),
    );
    const cancelled = await client.callTool({ name: "cancel_action", arguments: { actionId: proposed.actionId } });
    expect(body(cancelled)).toEqual({ actionId: proposed.actionId, status: "declined" });
    const confirm = await client.callTool({
      name: "confirm_action",
      arguments: { confirmationToken: proposed.confirmationToken },
    });
    expect(confirm.isError).toBe(true);
  });

  it("a token from another store can't see or confirm this store's data (D13)", async () => {
    const clientA = await httpClient((await token(a.cookie)).token);
    const clientB = await httpClient((await token(b.cookie)).token);
    const orderA = body(await clientA.callTool({ name: "get_order", arguments: { orderNumber: 1201 } })) as {
      id: string;
      payments: { id: string }[];
    };
    const viaB = await clientB.callTool({ name: "get_order", arguments: { orderNumber: 1201 } });
    expect(body(viaB).id).not.toBe(orderA.id);
    const foreign = await clientB.callTool({
      name: "refund_payment",
      arguments: { paymentId: orderA.payments[0]!.id, amountCents: 100, reason: "x" },
    });
    expect(foreign.isError).toBe(true);
    expect(body(foreign)).toMatchObject({ error: { code: "not_found" } });

    const proposed = body(
      await clientA.callTool({
        name: "refund_payment",
        arguments: { paymentId: orderA.payments[0]!.id, amountCents: 100, reason: "x" },
      }),
    );
    const stolen = await clientB.callTool({
      name: "confirm_action",
      arguments: { confirmationToken: proposed.confirmationToken },
    });
    expect(stolen.isError).toBe(true);
    expect(body(stolen)).toMatchObject({ error: { code: "not_found" } });
    const cancel = await clientB.callTool({ name: "cancel_action", arguments: { actionId: proposed.actionId } });
    expect(cancel.isError).toBe(true);
  });

  it("an MCP client can't cancel an action a chat run is waiting on", async () => {
    const runId = (
      await h.t.db
        .insertInto("runs")
        .values({
          store_id: a.storeId,
          source: "chat",
          provider: "fake",
          model: "fake",
          status: "running",
          error: null,
          finished_at: null,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const action = await h.t.db
      .insertInto("pending_actions")
      .values({
        store_id: a.storeId,
        run_id: runId,
        source: "chat",
        tool: "issue_credit",
        input: "{}",
        summary: "x",
        status: "pending",
        confirmation_token_hash: null,
        expires_at: new Date(Date.now() + 60_000),
        decided_at: null,
        decided_by: null,
        result: null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const client = await httpClient((await token(a.cookie)).token);
    const r = await client.callTool({ name: "cancel_action", arguments: { actionId: action.id } });
    expect(r.isError).toBe(true);
  });
});

describe("MCP in memory (stdio uses the same server)", () => {
  it("derives write idempotency keys from request id, tool and input (D3)", () => {
    const k = mcpIdempotencyKey(7, "add_note", { body: "x", orderNumber: 1042, customerId: null });
    expect(mcpIdempotencyKey(7, "add_note", { customerId: null, orderNumber: 1042, body: "x" })).toBe(k);
    expect(mcpIdempotencyKey(8, "add_note", { customerId: null, orderNumber: 1042, body: "x" })).not.toBe(k);
    expect(mcpIdempotencyKey(7, "add_note", { customerId: null, orderNumber: 1042, body: "y" })).not.toBe(k);
  });

  it("write tools run directly", async () => {
    const server = createMcpServer({ db: h.t.db, storeId: a.storeId, tools: catalog, now: () => new Date() });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "mem", version: "1.0.0" });
    await client.connect(clientSide);
    clients.push(client);
    const r = await client.callTool({
      name: "add_note",
      arguments: { customerId: null, orderNumber: 1042, body: "Called the customer back." },
    });
    if (r.isError) throw new Error(JSON.stringify(r.content));
    const notes = await h.t.db
      .selectFrom("notes")
      .select("body")
      .where("store_id", "=", a.storeId)
      .where("body", "=", "Called the customer back.")
      .execute();
    expect(notes).toHaveLength(1);
  });
});
