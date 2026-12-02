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

## Store data (read-only admin pages)

- `GET /api/customers?q=&limit=50&cursor=` → `{ items: [{ id, name, email, orderCount, totalSpentCents, createdAt }], nextCursor }`
- `GET /api/customers/:id` → getCustomer service shape
- `GET /api/orders?q=&customerId=&limit=50&cursor=` → `{ items: [{ id, number, customer: { id, name }, totalCents, refundedCents, createdAt, flags: { duplicateCharge, withinRefundWindow } }], nextCursor }` (q matches order number or customer name/email)
- `GET /api/orders/:number` → getOrder service shape
- `GET /api/subscriptions?status=` → `{ items: [...] }`
- `GET /api/licenses/:idOrKey` → getLicense service shape
- `GET /api/support-messages?customerId=` → `{ items: [...] }`

Customer-written fields are returned as plain strings here (the UI renders them as text, never HTML).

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

## Approvals (D4)

- `GET /api/actions?status=pending` → `{ items: [{ id, runId, source, tool, input, summary, details, status, expiresAt, createdAt, decidedAt, decidedBy, result }] }`
- `POST /api/actions/:id/approve` → `{ actionId, status: "executed" | "failed", result?, error? }`; 409 if already decided or expired.
- `POST /api/actions/:id/decline` → `{ actionId, status: "declined" }`; 409 likewise.

A waiting run resumes when its action is decided; the SSE stream emits `approval_resolved`.

## MCP (D10)

- `POST /mcp` — MCP Streamable HTTP transport. Auth: `Authorization: Bearer <token>` where the token is
  created by `POST /api/mcp-tokens` → `{ token, url }` (shown once; scoped to the session's store; only
  its hash is stored; expires with the store).
- stdio: `npm run mcp -w @deskhand/api -- --store <storeId>` for local hosts (Claude Desktop config in README).
- Tools: the catalog's read and write tools run directly. Guarded tools return `{ status: "pending_approval", actionId, summary, details, confirmationToken, expiresAt }`; the action also appears in the UI's approvals list.
  `confirm_action { confirmationToken }` executes it (D10); `cancel_action { actionId }` declines it.

## Health

- `GET /api/health` → `{ ok: true }`
