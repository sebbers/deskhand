/**
 * Safe writes: add_note and resend_receipt. Both go through withIdempotency (D3).
 */
import { notFound } from "../errors.js";
import { formatCents } from "../money.js";
import { invalid, requireText, requireUuid, type OrderRef, type WriteCtx } from "./context.js";
import { withIdempotency } from "./idempotency.js";
import { resolveOrder } from "./lookups.js";

export interface AddNoteInput {
  customerId: string | null;
  /** Order number or uuid. */
  order: OrderRef | null;
  body: string;
  author: "staff" | "agent";
}

export async function addNote(ctx: WriteCtx, input: AddNoteInput) {
  const { storeId, now } = ctx;
  const body = requireText(input.body, "body", 2000);
  if (input.customerId === null && input.order === null) throw invalid("a note needs a customer or an order");
  if (input.author !== "staff" && input.author !== "agent") throw invalid('author must be "staff" or "agent"');
  const clean = { customerId: input.customerId, order: input.order, body, author: input.author };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "add_note", clean, async (trx) => {
    let customerId: string | null = null;
    if (clean.customerId !== null) {
      requireUuid(clean.customerId, "customer");
      const c = await trx
        .selectFrom("customers")
        .select("id")
        .where("store_id", "=", storeId)
        .where("id", "=", clean.customerId)
        .executeTakeFirst();
      if (!c) throw notFound("customer");
      customerId = c.id;
    }
    const order = clean.order !== null ? await resolveOrder(trx, storeId, clean.order) : null;
    if (order && customerId && order.customer_id !== customerId) {
      throw invalid(`order ${order.number} belongs to a different customer`);
    }
    const row = await trx
      .insertInto("notes")
      .values({
        store_id: storeId,
        customer_id: customerId ?? order?.customer_id ?? null,
        order_id: order?.id ?? null,
        author: clean.author,
        body,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { noteId: row.id, orderNumber: order?.number ?? null, summary: "Note added" };
  });
}

export async function resendReceipt(ctx: WriteCtx, input: { order: OrderRef }) {
  const { storeId, now } = ctx;
  const clean = { order: input.order };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "resend_receipt", clean, async (trx) => {
    const order = await resolveOrder(trx, storeId, clean.order);
    const customer = await trx
      .selectFrom("customers")
      .select(["name", "email"])
      .where("store_id", "=", storeId)
      .where("id", "=", order.customer_id)
      .executeTakeFirstOrThrow();
    const items = await trx
      .selectFrom("order_items")
      .innerJoin("products", "products.id", "order_items.product_id")
      .select(["products.name", "order_items.quantity", "order_items.seats", "order_items.unit_price_cents"])
      .where("order_items.store_id", "=", storeId)
      .where("order_items.order_id", "=", order.id)
      .execute();
    const lines = items.map(
      (i) =>
        `${i.name} x${i.quantity} (${i.seats} seat${i.seats === 1 ? "" : "s"}): ${formatCents(i.unit_price_cents * i.quantity, order.currency)}`,
    );
    const subject = `Your Fieldmark Type receipt for order ${order.number}`;
    const body = [
      `Hi ${customer.name},`,
      "",
      `Here is your receipt for order ${order.number} (${order.created_at.toISOString().slice(0, 10)}).`,
      "",
      ...lines,
      `Total: ${formatCents(order.total_cents, order.currency)}`,
      "",
      "Fieldmark Type",
    ].join("\n");
    const row = await trx
      .insertInto("outbox_emails")
      .values({ store_id: storeId, to_email: customer.email, subject, body, created_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    return {
      emailId: row.id,
      orderNumber: order.number,
      to: customer.email,
      summary: `Receipt for order ${order.number} queued to ${customer.email}`,
    };
  });
}
