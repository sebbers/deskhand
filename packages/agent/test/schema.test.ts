import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toJsonSchema, toToolSpec, toToolSpecs, ToolSchemaError } from "../src/schema.js";
import type { ToolDef } from "../src/types.js";

const tool = (input: z.ZodObject, extra: Partial<ToolDef> = {}): ToolDef => ({
  name: "t",
  description: "a tool",
  kind: "read",
  input,
  run: async () => null,
  ...extra,
});

describe("toJsonSchema (D7 strict schemas)", () => {
  it("produces closed objects with every property required, nullable as anyOf with null", () => {
    const s = toJsonSchema(
      "t",
      z.object({
        orderNumber: z.number().int().positive(),
        amountCents: z.number().int(),
        reason: z.string().max(200).nullable(),
        kind: z.enum(["a", "b"]),
        items: z.array(z.object({ sku: z.string().min(1), qty: z.number().int() })),
        address: z.object({ line: z.string() }).nullable(),
        id: z.uuid(),
      }),
    );
    expect(s.type).toBe("object");
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(["orderNumber", "amountCents", "reason", "kind", "items", "address", "id"]);
    expect(s).not.toHaveProperty("$schema");
    const props = s.properties as Record<string, Record<string, unknown>>;
    expect(props.orderNumber).toEqual({ type: "integer" }); // min/max stripped, zod still enforces
    expect(props.reason).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(props.id).toEqual({ type: "string", format: "uuid" });
    const item = (props.items as { items: Record<string, unknown> }).items;
    expect(item.additionalProperties).toBe(false);
    expect(item.required).toEqual(["sku", "qty"]);
    const address = (props.address as { anyOf: Record<string, unknown>[] }).anyOf[0]!;
    expect(address.additionalProperties).toBe(false);
  });

  it("rejects .optional() fields", () => {
    expect(() => toJsonSchema("t", z.object({ a: z.string().optional() }))).toThrow(ToolSchemaError);
    expect(() => toJsonSchema("t", z.object({ a: z.string().optional() }))).toThrow(/use \.nullable\(\)/);
  });

  it("rejects nested optional fields and defaults", () => {
    expect(() => toJsonSchema("t", z.object({ o: z.object({ b: z.number().optional() }) }))).toThrow(/o\.b/);
    expect(() => toJsonSchema("t", z.object({ a: z.number().default(1) }))).toThrow(ToolSchemaError);
  });

  it("rejects records and open objects", () => {
    expect(() => toJsonSchema("t", z.object({ m: z.record(z.string(), z.number()) }))).toThrow(ToolSchemaError);
    expect(() => toJsonSchema("t", z.looseObject({ a: z.string() }))).toThrow(ToolSchemaError);
  });

  it("rejects unrepresentable types", () => {
    expect(() => toJsonSchema("t", z.object({ d: z.date() }))).toThrow(ToolSchemaError);
  });
});

describe("toToolSpecs", () => {
  it("checks names, duplicates and guarded previews at startup", () => {
    expect(() => toToolSpec(tool(z.object({}), { name: "bad name" }))).toThrow(/name/);
    expect(() => toToolSpecs([tool(z.object({})), tool(z.object({}))])).toThrow(/duplicate/);
    expect(() => toToolSpec(tool(z.object({}), { kind: "guarded" }))).toThrow(/preview/);
  });

  it("keeps catalog order and passes the description", () => {
    const specs = toToolSpecs([tool(z.object({}), { name: "b" }), tool(z.object({}), { name: "a" })]);
    expect(specs.map((s) => s.name)).toEqual(["b", "a"]);
    expect(specs[0]!.description).toBe("a tool");
    expect(specs[0]!.parameters).toEqual({ type: "object", properties: {}, required: [], additionalProperties: false });
  });
});
