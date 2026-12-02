/**
 * zod v4 tool schemas -> provider-neutral ToolSpec (D7).
 *
 * The convention (types.ts) is checked here and a tool that breaks it throws at startup, so a bad
 * schema never reaches a provider: closed objects, every property required ("optional" is
 * `.nullable()`), no records or recursive types. Nullable fields come out of zod as
 * `anyOf: [X, {type: "null"}]`, which both Anthropic and OpenAI strict modes accept.
 *
 * Keywords that strict tool schemas don't support (minimum/maximum, length limits, patterns,
 * unknown string formats) are removed from what the model sees. zod still enforces them on every
 * call before anything runs (D5), and a violation goes back to the model as an error result.
 * Tests: test/schema.test.ts.
 */
import { z } from "zod";
import type { ToolDef, ToolSpec } from "./types.js";

export class ToolSchemaError extends Error {
  constructor(tool: string, problem: string) {
    super(`tool ${tool}: ${problem}`);
    this.name = "ToolSchemaError";
  }
}

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** Constraints strict mode rejects; zod enforces them instead. */
const STRIPPED = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
]);
const SUPPORTED_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "uri",
  "ipv4",
  "ipv6",
  "uuid",
]);
const UNSUPPORTED = ["patternProperties", "propertyNames", "if", "then", "else", "not", "dependentSchemas"];

type JsonSchema = Record<string, unknown>;

function clean(tool: string, node: unknown, path: string): unknown {
  if (Array.isArray(node)) return node.map((n, i) => clean(tool, n, `${path}[${i}]`));
  if (node === null || typeof node !== "object") return node;
  const src = node as JsonSchema;
  for (const key of UNSUPPORTED) {
    if (key in src)
      throw new ToolSchemaError(tool, `${path || "input"} uses "${key}", which strict mode doesn't support`);
  }
  if ("$ref" in src || "$defs" in src || "definitions" in src) {
    throw new ToolSchemaError(tool, `${path || "input"} is recursive or reused by reference; inline it`);
  }
  if ("default" in src) {
    throw new ToolSchemaError(tool, `${path || "input"} has a default; every field must be required (use .nullable())`);
  }
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(src)) {
    if (STRIPPED.has(key)) continue;
    if (key === "minItems" && typeof value === "number" && value > 1) continue;
    if (key === "format" && typeof value === "string" && !SUPPORTED_FORMATS.has(value)) continue;
    if (key === "properties" && value && typeof value === "object") {
      const props: JsonSchema = {};
      for (const [name, child] of Object.entries(value as JsonSchema)) {
        props[name] = clean(tool, child, path ? `${path}.${name}` : name);
      }
      out.properties = props;
      continue;
    }
    out[key] = clean(tool, value, path);
  }
  const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object"));
  if (isObject) {
    const props = (out.properties ?? {}) as JsonSchema;
    if ("additionalProperties" in src && src.additionalProperties !== false) {
      throw new ToolSchemaError(tool, `${path || "input"} allows additional properties (records aren't allowed)`);
    }
    const required = new Set((out.required as string[] | undefined) ?? []);
    const missing = Object.keys(props).filter((k) => !required.has(k));
    if (missing.length > 0) {
      throw new ToolSchemaError(
        tool,
        `${missing.map((m) => (path ? `${path}.${m}` : m)).join(", ")} must be required; use .nullable() instead of .optional()`,
      );
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

/** JSON Schema for a zod object, cleaned for strict mode. Throws ToolSchemaError on a convention break. */
export function toJsonSchema(tool: string, schema: z.ZodObject): JsonSchema {
  let raw: JsonSchema;
  try {
    raw = z.toJSONSchema(schema, {
      io: "input",
      target: "draft-2020-12",
      unrepresentable: "throw",
      cycles: "throw",
      reused: "inline",
    }) as JsonSchema;
  } catch (err) {
    throw new ToolSchemaError(tool, `schema can't be converted: ${(err as Error).message}`);
  }
  const out = clean(tool, raw, "") as JsonSchema;
  if (out.type !== "object") throw new ToolSchemaError(tool, "input must be a z.object");
  return out;
}

export function toToolSpec(tool: ToolDef): ToolSpec {
  if (!TOOL_NAME.test(tool.name)) throw new ToolSchemaError(tool.name, "name must match ^[a-zA-Z0-9_-]{1,64}$");
  if (!tool.description.trim()) throw new ToolSchemaError(tool.name, "description is empty");
  if (tool.kind === "guarded" && !tool.preview) {
    throw new ToolSchemaError(tool.name, "guarded tools need preview() for the approval card (D4)");
  }
  return { name: tool.name, description: tool.description, parameters: toJsonSchema(tool.name, tool.input) };
}

/**
 * Checks a whole catalog at startup and returns the specs in catalog order. The order is part of
 * the prompt-cache prefix, so callers pass the same static array every time.
 */
export function toToolSpecs(tools: readonly ToolDef[]): ToolSpec[] {
  const seen = new Set<string>();
  return tools.map((tool) => {
    if (seen.has(tool.name)) throw new ToolSchemaError(tool.name, "duplicate tool name");
    seen.add(tool.name);
    return toToolSpec(tool);
  });
}
