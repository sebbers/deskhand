/**
 * The tool catalog (D7): defined once, used by every provider adapter, the loop and the MCP server.
 */
import type { ToolDef } from "../types.js";
import {
  cancelSubscriptionTool,
  changeSeatsTool,
  issueCreditTool,
  refundPaymentTool,
  replyToCustomerTool,
  revokeLicenseTool,
} from "./guarded.js";
import {
  findCustomersTool,
  getCustomerTool,
  getLicenseTool,
  getOrderTool,
  getSubscriptionTool,
  getSupportMessageTool,
  listOrdersTool,
  listSupportMessagesTool,
} from "./read.js";
import { addNoteTool, deactivateActivationTool, resendReceiptTool } from "./write.js";

export const catalog: ToolDef[] = [
  findCustomersTool,
  getCustomerTool,
  getOrderTool,
  listOrdersTool,
  getSubscriptionTool,
  getLicenseTool,
  listSupportMessagesTool,
  addNoteTool,
  resendReceiptTool,
  deactivateActivationTool,
  refundPaymentTool,
  revokeLicenseTool,
  cancelSubscriptionTool,
  issueCreditTool,
  changeSeatsTool,
  // Phase 3 step 1. Appended: the catalog order is part of the prompt-cache prefix (schema.ts).
  getSupportMessageTool,
  replyToCustomerTool,
];

const byName = new Map(catalog.map((t) => [t.name, t]));

export function getTool(name: string): ToolDef | undefined {
  return byName.get(name);
}

export { defineTool } from "./define.js";
