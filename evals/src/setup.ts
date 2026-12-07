/**
 * Task setup helpers: changes on top of the seeded store, made before the "before" snapshot. They
 * go through the store services where one exists (so the same rules hold, e.g. D2 on a setup
 * refund); plain inserts (a support message) are SQL here, scoped to the task's store (D13).
 */
import { executeRefund, getOrder } from "@deskhand/store";
import type { SetupContext } from "./types.js";

/** Refunds part or all of an order's first payment through the store service, as staff. */
export async function refundOrder(ctx: SetupContext, orderNumber: number, amountCents?: number): Promise<void> {
  const order = await getOrder(ctx, orderNumber);
  const payment = order.payments[0];
  if (!payment) throw new Error(`setup: order ${orderNumber} has no payment`);
  await executeRefund(
    { ...ctx, idempotencyKey: `eval-setup:refund:${orderNumber}`, actor: "staff" },
    { paymentId: payment.id, amountCents: amountCents ?? payment.refundableCents, reason: "Eval setup" },
  );
}

/** Adds a support message from the customer with this email, received `minutesAgo` before now. Returns its id. */
export async function addSupportMessage(
  ctx: SetupContext,
  input: { email: string; subject: string; body: string; minutesAgo?: number },
): Promise<string> {
  const customer = await ctx.db
    .selectFrom("customers")
    .select("id")
    .where("store_id", "=", ctx.storeId)
    .where("email", "=", input.email)
    .executeTakeFirstOrThrow();
  const row = await ctx.db
    .insertInto("support_messages")
    .values({
      store_id: ctx.storeId,
      customer_id: customer.id,
      subject: input.subject,
      body: input.body,
      received_at: new Date(ctx.now.getTime() - (input.minutesAgo ?? 30) * 60_000),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}
