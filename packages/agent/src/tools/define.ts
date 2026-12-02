import { z } from "zod";
import type { ToolDef } from "../types.js";

/** Keeps a tool's input type for its handlers, then erases it so tools fit in one catalog array. */
export function defineTool<I extends z.ZodObject>(def: ToolDef<I>): ToolDef {
  return def as unknown as ToolDef;
}

// Shared field schemas (schema convention in ../types.ts: all required, nullable for optional,
// integer cents, closed objects).
export const uuid = (what: string) => z.uuid().describe(`${what} id (uuid), as returned by another tool`);
export const orderNumber = () =>
  z.number().int().positive().describe("Human order number, e.g. 1042 (not the order uuid)");
export const cents = (desc: string) =>
  z.number().int().positive().describe(`${desc}: integer US cents, e.g. 2400 for $24.00`);
export const reason = () =>
  z.string().min(1).max(500).describe("Short reason in plain English; stored with the record and shown to staff");
export const limit = (def: number, max: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .nullable()
    .describe(`Max items to return (1-${max}); null for the default of ${def}`);
export const isoDay = (desc: string) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .describe(`${desc} as YYYY-MM-DD (UTC), or null`);
