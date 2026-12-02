/**
 * issue_credit (guarded). One credit is 1 cent to $500.00 (CREDIT_CAP_CENTS); larger amounts are
 * StoreError("limit"). Credits have no redemptions in v1: the balance is the sum issued.
 */
import { notFound, StoreError } from "../errors.js";
import { formatCents, isPositiveCents } from "../money.js";
import { invalid, requireText, requireUuid, type ServicePreview, type StoreCtx, type WriteCtx } from "./context.js";
import type { Database } from "../database.js";
import { withIdempotency } from "./idempotency.js";
import { CREDIT_CAP_CENTS } from "./policy.js";

export interface CreditInput {
  customerId: string;
  amountCents: number;
  reason: string;
}

async function loadCustomer(db: Database, storeId: string, id: string) {
  requireUuid(id, "customer");
  const c = await db
    .selectFrom("customers")
    .select(["id", "name", "email"])
    .where("store_id", "=", storeId)
    .where("id", "=", id)
    .executeTakeFirst();
  if (!c) throw notFound("customer");
  return c;
}

function validate(input: CreditInput) {
  if (!isPositiveCents(input.amountCents)) throw invalid("amountCents must be a positive integer number of cents");
  if (input.amountCents > CREDIT_CAP_CENTS) {
    throw new StoreError("limit", `a single credit can be at most ${formatCents(CREDIT_CAP_CENTS)}`, {
      capCents: CREDIT_CAP_CENTS,
    });
  }
  requireText(input.reason, "reason", 500);
}

async function balance(db: Database, storeId: string, customerId: string) {
  const rows = await db
    .selectFrom("credits")
    .select("amount_cents")
    .where("store_id", "=", storeId)
    .where("customer_id", "=", customerId)
    .execute();
  return rows.reduce((s, r) => s + r.amount_cents, 0);
}

export async function previewIssueCredit(ctx: StoreCtx, input: CreditInput): Promise<ServicePreview> {
  const c = await loadCustomer(ctx.db, ctx.storeId, input.customerId);
  validate(input);
  const current = await balance(ctx.db, ctx.storeId, c.id);
  const amount = formatCents(input.amountCents);
  return {
    summary: `Issue ${amount} store credit to ${c.name}`,
    details: {
      customer: c.name,
      customerEmail: c.email,
      amountCents: input.amountCents,
      amount,
      balanceBeforeCents: current,
      balanceAfterCents: current + input.amountCents,
      reason: input.reason,
    },
  };
}

export async function executeIssueCredit(ctx: WriteCtx, input: CreditInput) {
  const { storeId } = ctx;
  const clean = { customerId: input.customerId, amountCents: input.amountCents, reason: input.reason.trim() };
  return withIdempotency(ctx.db, storeId, ctx.idempotencyKey, "issue_credit", clean, async (trx) => {
    const c = await loadCustomer(trx, storeId, clean.customerId);
    validate(clean);
    const row = await trx
      .insertInto("credits")
      .values({
        store_id: storeId,
        customer_id: c.id,
        amount_cents: clean.amountCents,
        reason: clean.reason,
        pending_action_id: ctx.pendingActionId ?? null,
        created_at: ctx.now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const after = await balance(trx, storeId, c.id);
    return {
      creditId: row.id,
      customerId: c.id,
      amountCents: clean.amountCents,
      balanceCents: after,
      summary: `Issued ${formatCents(clean.amountCents)} credit; balance ${formatCents(after)}`,
    };
  });
}
