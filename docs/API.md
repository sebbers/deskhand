# Deskhand HTTP API (v1)

The contract between apps/api and apps/web. JSON everywhere, money in integer cents (D1), times in
ISO 8601 UTC. Errors: `{ "error": { "code": "not_found" | "invalid" | "conflict" | "limit" | "unauthenticated" | "rate_limited" | "spend_cap", "message": "..." } }`
with 404 / 400 / 409 / 422 / 401 / 429 / 429.

## Sessions and stores (D13)

No accounts in v1. A visitor gets their own freshly seeded demo store, which expires after 24 hours.

- `POST /api/demo` → 201 `{ storeId, name, expiresAt }`. Seeds a store (asOf = today) and sets an
  httpOnly, SameSite=Lax cookie `dh_session` (random token; only its sha256 is stored). A visitor who
  already has a live session gets their existing store back (200).
- `GET /api/session` → `{ storeId, name, expiresAt, today, provider: { name, model }, limits: { runsPerHour, dailySpendCapMicros } }` or 401.
- `POST /api/session/reset` → re-seeds: a new store for the same session; the old one is purged.

Every route below needs the cookie and is scoped to its store.

## Store data (admin pages)

- `GET /api/customers?q=&limit=50&cursor=` → `{ items: [{ id, name, email, orderCount, totalSpentCents, createdAt }], nextCursor }`
- `GET /api/customers/:id` → getCustomer service shape
- `GET /api/orders?q=&customerId=&limit=50&cursor=` → `{ items: [{ id, number, customer: { id, name }, totalCents, refundedCents, createdAt, flags: { duplicateCharge, withinRefundWindow } }], nextCursor }` (q matches order number or customer name/email)
- `GET /api/orders/:number` → getOrder service shape
- `GET /api/subscriptions?status=` → `{ items: [...] }`
- `GET /api/licenses/:idOrKey` → getLicense service shape
- `GET /api/support-messages?customerId=&status=open|answered|closed&limit=50` → `{ items: [{ id, customer: { id, name, email }, subject, body, receivedAt, status, answeredBy, answeredAt, closedBy, closedAt }], counts: { open, answered, closed }, truncated }` newest first, max 100 (D16). `counts` ignores the `status` filter.
- `GET /api/support-messages/:id` → the same message shape plus `replies: [{ id, to, subject, draftedBody, sentBody, edited, sentBy, sentAt, pendingActionId }]` (D15) and `pendingReplies`: the pending `reply_to_customer` actions for this message, in the `GET /api/actions` item shape.
- `POST /api/support-messages/:id/close` → `{ messageId, status: "closed", closedBy, closedAt }`. Closes an open message without a reply; nothing is sent. 400 `invalid` if it is already answered or closed. Idempotent per message (D3).

Customer-written fields are returned as plain strings here (the UI renders them as text, never HTML).

## Store settings (D18)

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
- `GET /api/runs/:runId` → `{ run: { id, conversationId, status, provider, model, turns, usage, costMicros, startedAt, finishedAt, error }, events: StoredRunEvent[] }` (the trace).
- `GET /api/runs?conversationId=&limit=20` → `{ items: [run summary + first user message] }` newest first.
- `POST /api/runs/:runId/stop` → 202. Aborts; a pending approval is declined.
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

## Health

- `GET /api/health` → `{ ok: true }`
