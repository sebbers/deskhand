/**
 * Write tools: safe and reversible, run without approval. Each runs through the store's
 * withIdempotency with ctx.idempotencyKey (D3).
 */
import { z } from "zod";
import { addNote, deactivateActivation, resendReceipt } from "@deskhand/store";
import { defineTool, orderNumber, uuid } from "./define.js";

export const addNoteTool = defineTool({
  name: "add_note",
  kind: "write",
  description:
    "Add an internal staff note to a customer and/or an order (customers never see notes). Use it to record what " +
    "was done or decided. Give customerId, orderNumber, or both. Returns { noteId, orderNumber }.",
  input: z.object({
    customerId: uuid("Customer").nullable(),
    orderNumber: orderNumber().nullable(),
    body: z.string().min(1).max(2000).describe("The note text"),
  }),
  run: (ctx, input) =>
    addNote(ctx, {
      customerId: input.customerId,
      order: input.orderNumber,
      body: input.body,
      author: ctx.actor === "staff" ? "staff" : "agent",
    }),
});

export const resendReceiptTool = defineTool({
  name: "resend_receipt",
  kind: "write",
  description:
    "Email the order receipt to the customer's address on file again (queued in the outbox). Returns { emailId, to }.",
  input: z.object({ orderNumber: orderNumber() }),
  run: (ctx, input) => resendReceipt(ctx, { order: input.orderNumber }),
});

export const deactivateActivationTool = defineTool({
  name: "deactivate_activation",
  kind: "write",
  description:
    "Deactivate one machine activation on a desktop license, freeing one seat (e.g. the customer replaced a laptop). " +
    "Get activation ids from get_license. Returns { licenseId, key, seatsUsed }.",
  input: z.object({ activationId: uuid("Activation") }),
  run: (ctx, input) => deactivateActivation(ctx, { activationId: input.activationId }),
});
