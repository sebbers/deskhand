# Store services

All in `@deskhand/store` (packages/store/src/services). Callers outside the store package use these; they
don't build SQL.

## Conventions

- First argument is a context: reads take `StoreCtx = { db, storeId, now }`; writes take
  `WriteCtx = StoreCtx & { idempotencyKey, actor?, pendingActionId? }`. The agent's `ToolContext` fits both.
- Every query filters on `ctx.storeId`. An id from another store, or a malformed id, is
  `StoreError("not_found")` (D13). Bad input is `"invalid"`, a reused idempotency key is `"conflict"`, a cap is
  `"limit"`.
- Money is integer cents (D1). `formatCents(cents, currency = "USD")` formats for display ("$24.00").
- Results are JSON-ready with ISO date strings. Customer-written text is returned raw; the agent's tools wrap it
  with `untrusted()` (D6).
- Every write goes through `withIdempotency(db, storeId, key, tool, input, fn)` (D3): the result is stored in
  `idempotency_keys` in the write's transaction; same key + same input returns it, different input is a
  conflict. Input is hashed as sorted-key JSON + sha256.
- Guarded actions have `previewX(ctx, input) -> { summary, details }` (validates, never writes) and
  `executeX(ctx, input)` (re-validates under row locks and writes).

## Functions

| Function | Notes |
| --- | --- |
| `findCustomers(ctx, query, limit?)` | name/email substring; max 25; `{ items, truncated }` |
| `getCustomer(ctx, customerId)` | orders summary (10), subscriptions, licenses, `creditBalanceCents`, notes, 5 support messages |
| `getOrder(ctx, numberOrId)` | items, payments with `refundedCents`/`refundableCents`/`duplicateOfEarlierPayment`, refunds, licenses, `daysSinceOrder`, `withinRefundWindow` (elapsed ≤ 30×24h), `duplicateCharge` |
| `listOrders(ctx, { customerId?, from?, to?, limit? })` | newest first, max 50 |
| `getSubscription(ctx, id)` | `daysRemaining`, `proratedRefundIfCanceledNowCents` |
| `getLicense(ctx, { id?, key? })` | `seatsUsed`, `seatsFree`, active activations (20) |
| `listSupportMessages(ctx, customerId \| null, limit?)` | max 20 |
| `addNote(wctx, { customerId, order, body, author })` | needs a customer or an order |
| `resendReceipt(wctx, { order })` | inserts into `outbox_emails` |
| `deactivateActivation(wctx, { activationId })` | frees one seat |
| `previewRefund` / `executeRefund(wctx, { paymentId, amountCents, reason })` | D2: payment row locked, refunds summed in the same transaction; over-refund is `invalid` with `remainingCents` |
| `previewRevokeLicense` / `executeRevokeLicense({ licenseId, reason })` | deactivates all activations, writes a note with the reason; already revoked is `invalid` |
| `previewCancelSubscription` / `executeCancelSubscription({ subscriptionId, when })` | `period_end` sets the flag; `now` cancels and refunds `floor(price × daysRemaining / totalDays)` against the order payment (locked), capped at what is refundable |
| `previewIssueCredit` / `executeIssueCredit({ customerId, amountCents, reason })` | ≤ $500.00 per credit (`limit`); no redemptions in v1, balance = sum |
| `previewChangeSeats` / `executeChangeSeats({ licenseId, seats })` | 1–100, ≠ current, ≥ active activations, license active; free in v1 |

`proration(priceCents, periodStart, periodEnd, now)`: days remaining counts from today's UTC date to period end
(today counts as used), clamped to the period; the refund rounds down to the cent.
