# Deskhand HTTP API (v1)

The contract between apps/api and apps/web. JSON everywhere, money in integer cents (D1), times in
ISO 8601 UTC. Errors: `{ "error": { "code": "not_found" | "invalid" | "conflict" | "limit" | "unauthenticated" | "rate_limited" | "spend_cap", "message": "..." } }`
with 404 / 400 / 409 / 422 / 401 / 429 / 429.

## Sessions and stores (D13)

No accounts in v1. A visitor gets their own freshly seeded demo store, which expires after 24 hours.

- `POST /api/demo` → 201 `{ storeId, name, expiresAt }`. Seeds a store (asOf = today) and sets an
  httpOnly, SameSite=Lax cookie `dh_session` (random token; only its sha256 is stored). A visitor who
  already has a live session gets their existing store back (200).
- `GET /api/session` → `{ storeId, name, expiresAt, isDemo, today, provider: { name, model }, limits: { runsPerHour, dailySpendCapMicros } }` or 401. `isDemo` is the store's own flag; the web app shows the "Try it" checklist when it is true.
- `POST /api/session/reset` → re-seeds: a new store for the same session; the old one is purged.

Every route below needs the cookie and is scoped to its store.

## Store data (admin pages)

- `GET /api/customers?q=&limit=50&cursor=` → `{ items: [{ id, name, email, orderCount, totalSpentCents, createdAt }], nextCursor }`
- `GET /api/customers/:id` → getCustomer service shape
- `GET /api/orders?q=&customerId=&limit=50&cursor=` → `{ items: [{ id, number, customer: { id, name }, totalCents, refundedCents, createdAt, flags: { duplicateCharge, duplicateChargeRefunded, withinRefundWindow } }], nextCursor }` (q matches order number or customer name/email)
- `GET /api/orders/:number` → getOrder service shape
- `GET /api/subscriptions?status=` → `{ items: [...] }`
- `GET /api/licenses/:idOrKey` → getLicense service shape
- `GET /api/support-messages?customerId=&status=open|answered|closed&limit=50` → `{ items: [{ id, customer: { id, name, email }, subject, body, receivedAt, status, answeredBy, answeredAt, closedBy, closedAt }], counts: { open, answered, closed }, truncated }` newest first, max 100 (D16). `counts` ignores the `status` filter.
- `GET /api/support-messages/:id` → the same message shape plus `replies: [{ id, to, subject, draftedBody, sentBody, edited, sentBy, sentAt, pendingActionId }]` (D15) and `pendingReplies`: the pending `reply_to_customer` actions for this message, in the `GET /api/actions` item shape. Also `unsentDrafts: [{ id, runId, outcome, at, draftedBody }]`, newest first, at most 5: drafts for this message that were never sent. `outcome` is `declined` (a person declined), `stopped` (the run ended before anyone decided) or `expired`. They are never listed in `replies`.
- `POST /api/support-messages/:id/close` → `{ messageId, status: "closed", closedBy, closedAt }`. Closes an open message without a reply; nothing is sent. 400 `invalid` if it is already answered or closed. Idempotent per message (D3).

Customer-written fields are returned as plain strings here (the UI renders them as text, never HTML).

## Store settings (D18)

- `GET /api/tour` → `{ done: { drafted, sent, refused, approved }, draftMessage: { id, subject, customerName } | null, pendingReplyMessageId, pendingActionWaiting, refuseOrder, approveOrder, latestRunId }`. Demo stores only (404 otherwise). Read-only, and only from the session's store (D13). It backs the "Try it" checklist:
  - `done` is derived from rows the product keeps: `drafted` = a reply was proposed, `sent` = a reply action was executed, `refused` = a run's guarded tool was refused with `agent_level` (D18), `approved` = any other guarded action was executed.
  - the rest says what each step should open: an open message to draft for (the charged-twice one while it is open, else any open one, else null), a draft already waiting, an action already waiting, and two orders that still have money to refund (1042 and 1214 while they do, else the newest that do, else null).
  - The fifth step (a trace was opened) is a page view, which the store does not record; the web app keeps it in the browser's localStorage per store id.
- `GET /api/settings` → `{ agentLevel: "draft_only" | "actions_with_approval", agentLevels: [...] }`
- `POST /api/settings/agent-level` body `{ agentLevel }` → `{ agentLevel }`. Takes effect on the next tool call,
  including in a run that is already going. Actions already waiting for approval are not withdrawn.

New demo stores start at `draft_only`: the agent can use read tools and `reply_to_customer`; any other write or
guarded tool call fails with tool error `agent_level` before anything runs or is proposed.

## Agent runs (D8, D9, D12)

A **conversation** is a chain of runs: each staff message starts a run that continues the previous
run's messages.

- `POST /api/runs` body `{ message: string (1..4000), conversationId: string | null }` → 202
  `{ runId, conversationId }`. Starts the run in the background. 429 `rate_limited` past the per-session
  limit; 429 `spend_cap` when the daily cap is reached (checked before starting); 409 `conflict` if the
  conversation already has a run in progress.
- `GET /api/runs/:runId/events` — **SSE**. Each event: `id: <seq>` (absent for text_delta),
  `event: <RunEvent.type>`, `data: <JSON RunEvent>`. Replays stored events after `Last-Event-ID` (or the
  `after` query param), then streams live ones; closes after `run_finished`. Heartbeat comment every 15 s.
- `GET /api/runs/:runId` → `{ run: { id, conversationId, status, provider, model, turns, usage, costMicros, startedAt, finishedAt, error, request, requestLabel, approvalWaitMs }, events: StoredRunEvent[] }` (the trace).
  - `approvalWaitMs`: how long the run waited for a person to approve or decline. `finishedAt - startedAt` minus this is the agent's working time; pages show the two apart. In the events, a guarded tool's `tool_finished.durationMs` is the tool's own time and its `waitMs` is the wait; `run_finished.approvalWaitMs` is the run's total.
  - `requestLabel`: for a request that carries only an id (`Draft a reply to support message <uuid>`), a title a person can read (`Draft a reply to Felix Brandt: “Charged twice?”`), else null. It holds customer-written text and is for staff pages only: `request`, which is what the model was given, is unchanged (D6).
- `GET /api/runs?conversationId=&limit=20` → `{ items: [run summary + first user message] }` newest first.
- `POST /api/runs/:runId/stop` → 202. Aborts; a pending approval is declined, with an `approval_resolved` event so its card stops asking. That event carries `reason: "run_stopped"`; a run cut off by a server restart closes its approvals with `reason: "run_interrupted"` (`"run_failed"` for a crash). The stored action status is `declined` in all three; pages word it from the reason ("Run stopped", "Run interrupted"), and "Expired" is kept for an approval window that ran out.
- `GET /api/conversations?limit=10` → `{ items: [{ id, title, startedAt, lastActivityAt, runs, active }] }`: this
  store's recent conversations (D13), latest activity first. `title` is the first request as staff read it (a draft
  request is named by customer and subject); `active` means a run in it is running or waiting for approval. The
  assistant column's "Earlier conversations" lists these; opening one loads it with the next route.
- `GET /api/conversations/:id` → `{ id, runs: [run summary], messages: [{ role, text, runId }] }`: the chat transcript for reloading the page (text only; tool calls are in each run's trace).

## Approvals (D4, D14, D15)

- `GET /api/actions?status=pending` → `{ items: [{ id, runId, source, tool, input, summary, details, status, expiresAt, createdAt, decidedAt, decidedBy, result }] }`
- `POST /api/actions/:id/approve` → `{ actionId, status: "executed" | "failed", result?, error? }`; 409 if already decided or expired.
  Optional body `{ editedText: string }` (D15), accepted only for `reply_to_customer`: the approver's text is sent
  instead of the drafted one, and both are stored. It is validated like the tool's own `body` (1–5000 characters);
  an invalid edit, or `editedText` on any other tool, is 400 `invalid` and the action stays pending. Text equal to
  the draft counts as no edit. A reply's `result` is `{ replyId, messageId, emailId, to, subject, edited, sentBody,
  messageStatus: "answered", summary }`, which is also what the waiting run's model sees. `subject` is
  `{ "untrusted_customer_text": "Re: ..." }` there, in `GET /api/actions` results and in MCP `confirm_action`
  (D6: it repeats the customer's subject); `GET /api/support-messages/:id` returns it as plain text for staff.
- `POST /api/actions/:id/decline` → `{ actionId, status: "declined" }`; 409 likewise.

A waiting run resumes when its action is decided; the SSE stream emits `approval_resolved`.

## MCP (D10)

- `POST /mcp` — MCP Streamable HTTP transport. Auth: `Authorization: Bearer <token>` where the token is
  created by `POST /api/mcp-tokens` → `{ token, url }` (shown once; scoped to the session's store; only
  its hash is stored; expires with the store).
- stdio: `npm run mcp -w @deskhand/api -- --store <storeId>` for local hosts (Claude Desktop config in README).
- Tools: the catalog's read and write tools run directly. Guarded tools return `{ status: "pending_approval", actionId, summary, details, confirmationToken, expiresAt }`; the action also appears in the UI's approvals list.
  `confirm_action { confirmationToken }` executes it (D10); `cancel_action { actionId }` declines it.
  `reply_to_customer` is guarded here too (D14): the call returns a pending action with the full reply text in
  `details.replyBody`, and nothing is sent until it is confirmed or approved in the UI. `confirm_action` sends the
  drafted text; editing (D15) is done on the approval card in the UI.
- Previews go to the host's model, so customer-written text in them is wrapped (D6): `details.customer`,
  `details.messageSubject` and `details.replySubject` are `{ "untrusted_customer_text": "..." }`, and `summary`
  has `[details.customer]` where the name would be ("Refund $48.00 to [details.customer] on order 1214"). The
  stored action, `GET /api/actions` and the approval card keep the plain text.
- The store's agent level applies (D18): at `draft_only`, a write or guarded tool other than `reply_to_customer`
  returns an `agent_level` tool error and creates no pending action.

## Experiments and the storefront preview (D19)

- `GET /api/experiments` → `{ items: Readout[] }`; `GET /api/experiments/:key` → one `Readout`:
  `{ experiment, variants: [{ key, name, weight, exposures, conversions, conversionRate, revenueCents,
  simulatedExposures }], comparisons: [{ variant, verdict, stats, summary }], srm, totals, headline }`. `verdict` is
  `not_enough_data` | `not_significant` | `better` | `worse`; `stats` has `absoluteLift`, `absoluteCi`,
  `relativeLift`, `relativeCi`, `z`, `pValue`, `significant` (null below 100 visitors or 5 orders per variant).
- `POST /api/experiments/:key/settings { status?: "running" | "stopped", trafficPercent?: 0-100 }` → the readout.
- `POST /api/storefront/visit { unitId, surface: "pricing_page" }` → `{ products, assignments: { [key]: { variant,
  inExperiment, reason, firstExposure } } }`; records the visitor's first exposure.
- `POST /api/storefront/checkout { unitId, sku, customerName, customerEmail, idempotencyKey }` → 201 `{ orderId,
  orderNumber, totalCents, licenseKey, subscriptionId, countedIn }`. Payment is simulated. Replaying the key returns
  the first result (D3).

## Health

- `GET /api/health` → `{ ok: true }`
