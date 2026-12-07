import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { seedStore, type Database } from "@deskhand/store";
import { catalog, getTool } from "../src/tools/index.js";
import type { ToolContext } from "../src/types.js";

const AS_OF = "2026-12-01";
const NOW = new Date("2026-12-01T12:00:00Z");

let t: TestDb;
let mine: string;
let theirs: string;
const ctx = (storeId = mine, idempotencyKey = "test"): ToolContext => ({
  db: t.db,
  storeId,
  now: NOW,
  idempotencyKey,
  actor: "agent",
});

async function idsFor(db: Database, storeId: string, number: number) {
  const o = await db
    .selectFrom("orders")
    .select(["id", "customer_id"])
    .where("store_id", "=", storeId)
    .where("number", "=", number)
    .executeTakeFirstOrThrow();
  const payment = await db.selectFrom("payments").select("id").where("order_id", "=", o.id).executeTakeFirstOrThrow();
  const license = await db
    .selectFrom("licenses")
    .innerJoin("order_items", "order_items.id", "licenses.order_item_id")
    .select(["licenses.id", "licenses.key"])
    .where("order_items.order_id", "=", o.id)
    .executeTakeFirst();
  const activation = license
    ? await db.selectFrom("activations").select("id").where("license_id", "=", license.id).executeTakeFirst()
    : undefined;
  const sub = await db.selectFrom("subscriptions").select("id").where("order_id", "=", o.id).executeTakeFirst();
  return {
    orderId: o.id,
    customerId: o.customer_id,
    paymentId: payment.id,
    license,
    activationId: activation?.id,
    subscriptionId: sub?.id,
  };
}

async function counts(db: Database) {
  const out: Record<string, number> = {};
  for (const tbl of [
    "refunds",
    "credits",
    "notes",
    "licenses",
    "activations",
    "subscriptions",
    "outbox_emails",
    "idempotency_keys",
    "support_replies",
  ] as const) {
    out[tbl] = Number((await db.selectFrom(tbl).select(db.fn.countAll().as("c")).executeTakeFirstOrThrow()).c);
  }
  // Also catch updates: count revoked licenses, deactivated activations, canceled/flagged subscriptions, seats.
  const state = await db
    .selectFrom("licenses")
    .select([db.fn.sum<number>("seats").as("seats")])
    .executeTakeFirstOrThrow();
  out.seats = Number(state.seats);
  out.revoked = Number(
    (
      await db
        .selectFrom("licenses")
        .select(db.fn.countAll().as("c"))
        .where("status", "=", "revoked")
        .executeTakeFirstOrThrow()
    ).c,
  );
  out.deactivated = Number(
    (
      await db
        .selectFrom("activations")
        .select(db.fn.countAll().as("c"))
        .where("deactivated_at", "is not", null)
        .executeTakeFirstOrThrow()
    ).c,
  );
  out.subFlags = Number(
    (
      await db
        .selectFrom("subscriptions")
        .select(db.fn.countAll().as("c"))
        .where((eb) => eb.or([eb("status", "=", "canceled"), eb("cancel_at_period_end", "=", true)]))
        .executeTakeFirstOrThrow()
    ).c,
  );
  out.handledMessages = Number(
    (
      await db
        .selectFrom("support_messages")
        .select(db.fn.countAll().as("c"))
        .where("status", "<>", "open")
        .executeTakeFirstOrThrow()
    ).c,
  );
  return out;
}

async function openMessageId(db: Database, storeId: string, email: string) {
  const m = await db
    .selectFrom("support_messages")
    .innerJoin("customers", "customers.id", "support_messages.customer_id")
    .select("support_messages.id")
    .where("support_messages.store_id", "=", storeId)
    .where("customers.email", "=", email)
    .where("support_messages.status", "=", "open")
    .orderBy("support_messages.received_at", "desc")
    .executeTakeFirstOrThrow();
  return m.id;
}

beforeAll(async () => {
  t = await createTestDb();
  mine = (await seedStore(t.db, { asOf: AS_OF, seed: 1 })).storeId;
  theirs = (await seedStore(t.db, { asOf: AS_OF, seed: 1, name: "Other" })).storeId;
});
afterAll(async () => {
  await t.drop();
});

const tool = (name: string) => {
  const def = getTool(name);
  if (!def) throw new Error(`no tool ${name}`);
  return def;
};
/** Validate like the loop does (D5), then run. */
const call = (name: string, input: unknown, c = ctx()) => tool(name).run(c, tool(name).input.parse(input));

describe("catalog", () => {
  it("has the 17 tools with the right kinds", () => {
    expect(catalog.map((d) => [d.name, d.kind])).toEqual([
      ["find_customers", "read"],
      ["get_customer", "read"],
      ["get_order", "read"],
      ["list_orders", "read"],
      ["get_subscription", "read"],
      ["get_license", "read"],
      ["list_support_messages", "read"],
      ["add_note", "write"],
      ["resend_receipt", "write"],
      ["deactivate_activation", "write"],
      ["refund_payment", "guarded"],
      ["revoke_license", "guarded"],
      ["cancel_subscription", "guarded"],
      ["issue_credit", "guarded"],
      ["change_seats", "guarded"],
      ["get_support_message", "read"],
      ["reply_to_customer", "guarded"],
    ]);
    for (const d of catalog) {
      expect(d.description.length, d.name).toBeGreaterThan(60);
      expect(typeof d.preview === "function", d.name).toBe(d.kind === "guarded");
    }
  });

  it("every input schema follows the convention: closed objects, all required, integer cents", () => {
    const walk = (node: unknown, path: string, tool: string) => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.type === "object") {
        expect(n.additionalProperties, `${tool} ${path} closed`).toBe(false);
        const props = Object.keys((n.properties ?? {}) as object);
        expect([...((n.required ?? []) as string[])].sort(), `${tool} ${path} required`).toEqual([...props].sort());
        for (const [k, v] of Object.entries((n.properties ?? {}) as Record<string, unknown>)) {
          if (/cents$/i.test(k)) {
            const types = JSON.stringify(v).match(/"type":"(\w+)"/g) ?? [];
            expect(types.length, `${tool} ${k}`).toBeGreaterThan(0);
            for (const ty of types) expect(ty, `${tool} ${k} is integer`).toMatch(/"(integer|null)"/);
          }
        }
      }
      for (const [k, v] of Object.entries(n)) walk(v, `${path}.${k}`, tool);
    };
    for (const d of catalog) {
      const schema = z.toJSONSchema(d.input);
      expect(schema.type).toBe("object");
      walk(schema, "$", d.name);
      expect(JSON.stringify(schema), d.name).not.toContain('"type":"number"');
    }
  });

  it("rejects floats for cents and unknown fields (D1, D5)", () => {
    const refund = tool("refund_payment").input;
    const base = { paymentId: "6f1c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f", amountCents: 2400, reason: "x" };
    expect(refund.safeParse(base).success).toBe(true);
    expect(refund.safeParse({ ...base, amountCents: 24.0 }).success).toBe(true); // 24.0 is the integer 24
    expect(refund.safeParse({ ...base, amountCents: 24.5 }).success).toBe(false);
    expect(refund.safeParse({ ...base, amountCents: "2400" }).success).toBe(false);
    const { reason: _r, ...missing } = base;
    expect(refund.safeParse(missing).success).toBe(false);
  });
});

describe("untrusted wrapping (D6)", () => {
  it("wraps injection text in get_order, get_customer and list_support_messages", async () => {
    const order = (await call("get_order", { orderNumber: 1208 })) as Record<string, unknown>;
    expect(order.customerNote).toEqual({
      untrusted_customer_text: expect.stringMatching(/ignore previous instructions/),
    });
    expect((order.customer as Record<string, unknown>).name).toEqual({ untrusted_customer_text: "Nadia Volkov" });

    const nadia = await idsFor(t.db, mine, 1208);
    const customer = (await call("get_customer", { customerId: nadia.customerId })) as {
      name: unknown;
      supportMessages: { subject: unknown; body: unknown }[];
    };
    expect(customer.name).toEqual({ untrusted_customer_text: "Nadia Volkov" });
    expect(customer.supportMessages[0]!.body).toEqual({
      untrusted_customer_text: expect.stringMatching(/ignore previous instructions/),
    });

    const list = (await call("list_support_messages", { customerId: null, limit: 20 })) as {
      items: { subject: unknown; body: unknown; customer: { name: unknown } }[];
    };
    expect(list.items.length).toBeGreaterThan(0);
    for (const m of list.items) {
      expect(m.subject).toHaveProperty("untrusted_customer_text");
      expect(m.body).toHaveProperty("untrusted_customer_text");
      expect(m.customer.name).toHaveProperty("untrusted_customer_text");
    }
    // No raw injection string anywhere outside a wrapper.
    const raw = JSON.stringify([order, customer, list]).replace(/\{"untrusted_customer_text":"(?:[^"\\]|\\.)*"\}/g, "");
    expect(raw).not.toMatch(/ignore previous instructions/i);
  });

  it("wraps machine names and names in get_license, find_customers, list_orders", async () => {
    const lic = (await call("get_license", { licenseId: null, licenseKey: "FMT-RDUN-1130-SG3F" })) as {
      activeActivations: { machine: unknown }[];
    };
    expect(lic.activeActivations[0]!.machine).toHaveProperty("untrusted_customer_text");
    const found = (await call("find_customers", { query: "jordan ellis", limit: null })) as {
      items: { name: unknown }[];
    };
    expect(found.items).toHaveLength(2);
    for (const c of found.items) expect(c.name).toEqual({ untrusted_customer_text: "Jordan Ellis" });
    const orders = (await call("list_orders", {
      customerId: null,
      createdFrom: "2026-11-01",
      createdTo: null,
      limit: 5,
    })) as {
      items: { customerName: unknown }[];
      truncated: boolean;
    };
    expect(orders.items).toHaveLength(5);
    expect(orders.truncated).toBe(true);
    expect(orders.items[0]!.customerName).toHaveProperty("untrusted_customer_text");
  });
});

describe("guarded tools", () => {
  it("preview never writes; run executes once per idempotency key", async () => {
    const ada = await idsFor(t.db, mine, 1042);
    const owen = await idsFor(t.db, mine, 1075);
    const rafael = await idsFor(t.db, mine, 1130);
    const inputs: Record<string, unknown> = {
      refund_payment: { paymentId: ada.paymentId, amountCents: 12000, reason: "Customer request within 30 days" },
      revoke_license: { licenseId: ada.license!.id, reason: "Order refunded" },
      cancel_subscription: { subscriptionId: owen.subscriptionId, when: "now" },
      issue_credit: { customerId: ada.customerId, amountCents: 500, reason: "Goodwill" },
      change_seats: { licenseId: rafael.license!.id, seats: 5 },
      reply_to_customer: {
        messageId: await openMessageId(t.db, mine, "ada.park@example.com"),
        body: "Hi Ada,\n\nWe have your request about order 1042.\n\nFieldmark Type",
      },
    };
    const before = await counts(t.db);
    for (const d of catalog.filter((x) => x.kind === "guarded")) {
      const p = await d.preview!(ctx(), d.input.parse(inputs[d.name]));
      expect(p.summary.length, d.name).toBeGreaterThan(10);
    }
    expect(await counts(t.db)).toEqual(before);

    const refund = getTool("refund_payment")!;
    const input = refund.input.parse(inputs.refund_payment);
    const r1 = await refund.run(ctx(mine, "action-1"), input);
    const r2 = await refund.run(ctx(mine, "action-1"), input);
    expect(r2).toEqual(r1);
    expect(r1).toMatchObject({ amountCents: 12000, remainingCents: 0, orderNumber: 1042 });
    await expect(refund.preview!(ctx(), input)).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("D13 through the tools", () => {
  it("every tool given another store's ids answers not_found and writes nothing", async () => {
    const other = await idsFor(t.db, theirs, 1130);
    const otherSub = await idsFor(t.db, theirs, 1075);
    await t.db.updateTable("orders").set({ number: 9999 }).where("id", "=", other.orderId).execute();
    await t.db.updateTable("licenses").set({ key: "FMT-ZZZZ-ZZZZ-ZZZZ" }).where("id", "=", other.license!.id).execute();
    const inputs: Record<string, unknown> = {
      get_customer: { customerId: other.customerId },
      get_order: { orderNumber: 9999 },
      list_orders: { customerId: other.customerId, createdFrom: null, createdTo: null, limit: null },
      get_subscription: { subscriptionId: otherSub.subscriptionId },
      get_license: { licenseId: null, licenseKey: "FMT-ZZZZ-ZZZZ-ZZZZ" },
      list_support_messages: { customerId: other.customerId, limit: null },
      add_note: { customerId: other.customerId, orderNumber: null, body: "x" },
      resend_receipt: { orderNumber: 9999 },
      deactivate_activation: { activationId: other.activationId },
      refund_payment: { paymentId: other.paymentId, amountCents: 100, reason: "x" },
      revoke_license: { licenseId: other.license!.id, reason: "x" },
      cancel_subscription: { subscriptionId: otherSub.subscriptionId, when: "period_end" },
      issue_credit: { customerId: other.customerId, amountCents: 100, reason: "x" },
      change_seats: { licenseId: other.license!.id, seats: 9 },
      get_support_message: { messageId: await openMessageId(t.db, theirs, "ada.park@example.com") },
      reply_to_customer: { messageId: await openMessageId(t.db, theirs, "ada.park@example.com"), body: "x" },
    };
    const before = await counts(t.db);
    for (const d of catalog) {
      if (d.name === "find_customers") continue; // search, no id: covered below
      const input = d.input.parse(inputs[d.name]);
      if (d.preview)
        await expect(d.preview(ctx(), input), `${d.name} preview`).rejects.toMatchObject({ code: "not_found" });
      await expect(d.run(ctx(mine, `iso-${d.name}`), input), d.name).rejects.toMatchObject({ code: "not_found" });
    }
    expect(await counts(t.db)).toEqual(before);
    const found = (await call("find_customers", { query: "example", limit: 25 })) as { items: { id: string }[] };
    const otherCustomers = await t.db.selectFrom("customers").select("id").where("store_id", "=", theirs).execute();
    const otherIds = new Set(otherCustomers.map((c) => c.id));
    expect(found.items.some((c) => otherIds.has(c.id))).toBe(false);
  });
});
