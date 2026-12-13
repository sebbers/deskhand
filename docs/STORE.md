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
| `listSupportMessages(ctx, customerId \| null, limit?)` | max 20; each with `status` and `answeredAt` (D16) |
| `getSupportMessage(ctx, messageId)` | one message with `status`, who answered or closed it and when, and `replies` (drafted and sent text, D15) |
| `listSupportInbox(ctx, { status?, customerId?, limit? })` | the inbox page: newest first, max 100, `counts` per status |
| `addNote(wctx, { customerId, order, body, author })` | needs a customer or an order |
| `resendReceipt(wctx, { order })` | inserts into `outbox_emails` |
| `deactivateActivation(wctx, { activationId })` | frees one seat |
| `previewRefund` / `executeRefund(wctx, { paymentId, amountCents, reason })` | D2: payment row locked, refunds summed in the same transaction; over-refund is `invalid` with `remainingCents`. The preview's `duplicateCharge` is about the order, not the payment picked: true when the order was charged twice and the refund is no more than what is held over the order's total (either of the two payments). Then the notes say the customer keeps the license; once the duplicate is refunded, a further refund is of the purchase and carries the revoke-license note. `orderTotalCents`, `orderPaidCents`, `orderPaidAfterCents` give the order's amounts beside the payment's. The same rule (`duplicateChargeState` in `policy.ts`) sets `duplicateChargeRefunded` on `getOrder` and on the orders list: charged twice and nothing held above the total any more, shown as a calm "Duplicate charge refunded" badge instead of the red one |
| `previewRevokeLicense` / `executeRevokeLicense({ licenseId, reason })` | deactivates all activations, writes a note with the reason; already revoked is `invalid` |
| `previewCancelSubscription` / `executeCancelSubscription({ subscriptionId, when })` | `period_end` sets the flag; `now` cancels and refunds `floor(price × daysRemaining / totalDays)` against the order payment (locked), capped at what is refundable |
| `previewIssueCredit` / `executeIssueCredit({ customerId, amountCents, reason })` | ≤ $500.00 per credit (`limit`); no redemptions in v1, balance = sum |
| `previewChangeSeats` / `executeChangeSeats({ licenseId, seats })` | 1–100, ≠ current, ≥ active activations, license active; free in v1 |
| `previewReply(ctx, { messageId, body })` / `executeReply(wctx, { messageId, draftedBody, sentBody })` | D14–D16: the message row is locked and must be open; writes one `outbox_emails` row ("Re: …" to the customer) and one `support_replies` row with both texts, marks the message answered by `actor`. Body 1–5000 characters. The preview carries the full text, the recipient and the message |
| `closeSupportMessage(wctx, { messageId })` | D16: open → closed, no email; answered or closed already is `invalid` |
| `getAgentLevel({ db, storeId })` / `setAgentLevel({ db, storeId }, level)` | D18. A plain setting, so no idempotency key: setting the same level twice is the same state |

`proration(priceCents, periodStart, periodEnd, now)`: days remaining counts from today's UTC date to period end
(today counts as used), clamped to the period; the refund rounds down to the cent.

## Support desk tables (migration 0003)

- `support_messages` gains `status` (`open` | `answered` | `closed`), `answered_by`/`answered_at` and
  `closed_by`/`closed_at`. A check constraint keeps them consistent with the status.
- `support_replies`: one row per reply sent, `unique (message_id)`, so a message is answered at most once.
  `drafted_body` is what the agent proposed, `sent_body` is what the approver sent, and `edited` is generated
  from the two. `pending_action_id` links the approval; `outbox_email_id` links the email (null for replies the
  seed wrote as history).
- `stores.agent_level` (`draft_only` | `actions_with_approval`). The column default is `draft_only`. Stores that
  existed when the migration ran keep `actions_with_approval`, which is how they behaved before it.

## Experiments (migration 0004, D19)

`services/experiments.ts`, `services/experiment-stats.ts`, `services/storefront.ts`; design in `docs/EXPERIMENTS.md`.

| Function | Notes |
| --- | --- |
| `assignVariant(experiment, unitId)` | pure: `sha256(key:traffic:unit)` decides taking part, `sha256(key:variant:unit)` picks by weight; stopped → control |
| `defineExperiment(ctx, { key, name, surface, trafficPercent, variants })` | 2–5 variants, integer weights summing to 100, first is the control; a key used twice is `invalid` |
| `listExperiments(ctx)` / `getExperiment(ctx, key)` | |
| `setExperimentSettings(ctx, key, { status?, trafficPercent? })` | the kill switch and traffic share; a plain setting like the agent level, no idempotency key |
| `exposeUnit(ctx, { surface, unitId })` | every experiment on the surface: the variant to render, storing the first exposure once (sticky) |
| `recordOrderConversion(trx, { storeId, unitId, orderId, valueCents, now })` | in the order's transaction: one conversion per exposed unit per running experiment |
| `getExperimentReadout(ctx, key)` | per-variant counts, rate and revenue; each variant against the control (`compareProportions`); SRM (`sampleRatioMismatch`); a headline |
| `listStorefrontProducts(ctx)` / `placeStorefrontOrder(wctx, { sku, customerName, customerEmail, unitId })` | a simulated purchase (D3): customer by email, order, payment, license or subscription, then the conversion |

Tables: `experiments` (`unique (store_id, key)`), `experiment_exposures` (primary key `(experiment_id, unit_id)`),
`experiment_conversions` (same primary key, foreign key to the exposure; `order_id` null for simulated rows).
