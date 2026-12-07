/**
 * D6 for approval previews. A guarded tool's preview names the customer, and a reply's preview
 * carries the subject they wrote. Staff read the preview on the approval card as it is. A model
 * must not: when a preview goes back to a model (the MCP server returns it to the host's model),
 * `previewForModel` wraps the customer-written detail fields with untrusted() and takes the same
 * text out of the one-line summary, which points at the wrapped field instead.
 *
 * The chat loop never hands a preview to its model (only the outcome after a person decided), so
 * this is used by the MCP server alone. The stored pending action keeps the plain preview.
 * Tests: packages/agent/test/preview.test.ts (every guarded tool), apps/api/test/mcp.test.ts.
 */
import { untrusted, type ActionPreview } from "./types.js";

/**
 * Detail keys whose value is text a customer wrote: their name, and a support message's subject
 * (also inside the reply subject, "Re: ..."). A new preview field holding customer text must be
 * added here; preview.test.ts fails if a customer's name reaches a model unwrapped.
 */
export const CUSTOMER_WRITTEN_DETAILS: readonly string[] = [
  "customer",
  "customerName",
  "messageSubject",
  "replySubject",
];

export function previewForModel(preview: ActionPreview): ActionPreview {
  const details: Record<string, unknown> = { ...preview.details };
  const found: { key: string; text: string }[] = [];
  for (const key of CUSTOMER_WRITTEN_DETAILS) {
    const value = details[key];
    if (typeof value !== "string" || value === "") continue;
    details[key] = untrusted(value);
    found.push({ key, text: value });
  }
  // Longest first, so a subject is replaced before a shorter text it happens to contain.
  let summary = preview.summary;
  for (const { key, text } of found.sort((a, b) => b.text.length - a.text.length)) {
    summary = summary.split(text).join(`[details.${key}]`);
  }
  return { summary, details };
}
