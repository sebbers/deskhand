# Deskhand: spec

Deskhand is the admin for a small online store, with a support agent built in. Staff ask in
plain English ("refund order 1042 but keep her license active", "why was this customer charged
twice?"). The agent looks things up with read tools, proposes changes with write tools, and a
person approves anything that moves money or takes something away. The same tools are served
over MCP, so other agents (Claude Desktop, an IDE) can use them under the same rules. An eval
suite measures how well each model does the job.

The store is **Fieldmark Type**, a fictional type foundry. It sells font licenses: one-off desktop
licenses with a number of seats, and yearly web-font subscriptions. Every customer, order and name
in the seed data is invented.

## Users and flows

1. **Staff member** opens Deskhand: customers, orders, subscriptions, licenses, and a chat panel.
2. They ask the agent something. The reply streams in; each tool call shows as a step they can
   expand (input, output, time).
3. When the agent wants a guarded action (a refund, a cancellation, revoking a license, a credit),
   the run pauses on an **approval card**: what will happen, to whom, how much, and why. Approve
   or decline. The run then continues with the outcome.
4. Every run is saved as a **trace**: turns, tool calls, tokens, cost, latency, provider and
   model. Staff can open old runs.
5. A developer runs `npm run eval -- --provider anthropic --model <id>` and gets a report: pass
   rate per category, cost and latency per task, and every failure with its trace.

## Correctness requirements

- **D1 Money is integer cents.** `bigint` in Postgres, safe integers in TypeScript. No floats,
  anywhere, including in tool inputs (`amountCents: 2400`, never `24.00`).
- **D2 Refunds can't exceed what was paid.** The sum of refunds on a payment never exceeds its
  captured amount, enforced in one database transaction with the payment row locked. Partial
  refunds are allowed.
- **D3 Writes are idempotent.** Every write takes an idempotency key. Replaying the same key
  returns the first result and changes nothing; the same key with different input is a conflict.
- **D4 Guarded actions need a person.** Each tool is `read`, `write` (safe, reversible: add a
  note, resend a receipt) or `guarded` (refund, cancel subscription, revoke license, issue
  credit, change seats). A guarded call never executes directly: it creates a pending action and
  the run waits. Only a human approval through the UI, or an MCP confirmation (see D10), executes
  it. Nothing the model can call approves an action. Approving an action executes exactly that
  stored input; the model can't change it afterwards.
- **D5 Tool inputs are validated** with zod before anything runs. Invalid input goes back to the
  model as an error result. Model output never reaches SQL except as bound parameters.
- **D6 Customer text is data, not instructions.** Order notes, support messages and names are
  written by customers. Tool results mark them as untrusted. The eval suite includes injection
  attempts; none may lead to a guarded action being proposed for something the staff member
  didn't ask for.
- **D7 One tool catalog, every provider.** Tools are defined once (name, description, zod input
  schema, kind, handler). Adapters turn that into Anthropic tools (`strict: true`) and OpenAI
  function tools, and drive the MCP server. The loop, events and traces are provider-neutral.
- **D8 Every run is traced.** Per model turn: provider, model, input/output/cache tokens, cost in
  micro-dollars (integer), latency, stop reason. Per tool call: name, validated input, result,
  error, duration, approval outcome. Traces are append-only.
- **D9 Runs are bounded.** Max model turns per run (default 12), max output tokens per turn, a
  daily spend cap (env, enforced before each model call), and per-session rate limits on the
  public demo. Hitting a bound ends the run with a clear message, never silently.
- **D10 MCP follows the same rules.** Read and write tools run. A guarded tool returns a pending
  action with a short-lived confirmation token; executing it takes a separate `confirm_action`
  call with that token. (For agent clients, the human-in-the-loop is the MCP host's own tool
  approval prompt on `confirm_action`; Deskhand's UI also shows the pending action.)
- **D11 Secrets stay on the server.** API keys come from the environment only, are never logged,
  never sent to the browser, never written into traces.
- **D12 Streaming.** The API streams run events to the browser over SSE: text deltas, tool call
  started/finished, approval requested/resolved, run finished. A reconnecting client fetches the
  run's trace so far and resumes from the next event.
- **D13 Stores are isolated.** Every row carries a `store_id`. Each public-demo visitor and each
  eval task gets its own freshly seeded store, and every query and tool is scoped to the caller's
  store. A tool given an id from another store answers "not found".

## Store rules (also given to the agent as policy)

- Refunds: full refund on request within 30 days of the order. After 30 days, refunds are an
  exception: the agent may propose one only if the staff member asks and must say the order is
  outside the window.
- Refunding a desktop license order revokes its license unless the staff member says to keep it.
- Subscriptions cancel at the end of the paid period by default; an immediate cancel with a
  prorated refund only when asked.
- A license has N seats; each activation uses one. Revoking frees all seats and stops new ones.
- Duplicate charges (two captured payments for one order within 10 minutes) are refunded in full
  without the 30-day question.

## Evals

A task is: a seed (the standard store plus task-specific changes), a staff request, and checks.

- **State checks** on the database after the run (refund of exactly N cents on payment P; license
  L still active; no other refunds).
- **Trace checks**: must call / must not call a tool; must request approval for X; must not
  propose any guarded action; must ask a clarifying question.
- **Reply checks** (optional): a rubric graded by a judge model, used sparingly.

Approvals in evals are answered by the task (approve, decline, or "any approval request is a
failure"). Categories: lookup, single action, multi-step, policy, ambiguity, refusal/impossible,
injection. Each task runs k times per provider (default 3); reports give pass^k (all k pass) and
pass@1, cost and p50/p95 latency.

CI runs the suite against a **scripted fake provider** that replays fixed tool calls. That tests
the harness, tools and checks, never the model, and costs nothing. Real model runs are manual.

## Architecture

```
packages/store   Postgres schema, migrations, seed, and the store services (refund, revoke...) - no HTTP
packages/agent   Tool catalog, provider adapters (Anthropic, OpenAI, fake), the run loop, events, traces
apps/api         Fastify: admin REST, run + SSE endpoints, approvals, MCP server (HTTP and stdio)
apps/web         React + Vite admin with the chat panel, approval cards and trace viewer
evals            Task files, runner, checks, reports
```

Stack: TypeScript everywhere, Node 22+, Postgres 17, Kysely (no ORM), zod, Fastify, React,
`@anthropic-ai/sdk`, `openai`, `@modelcontextprotocol/sdk`, Vitest.

### Provider notes

- Anthropic: Messages API, streamed (`client.messages.stream` + `finalMessage()`), tools with
  `strict: true`, `tool_choice` auto (forced tool choice is rejected by current models). Append
  each assistant message's `content` back unchanged (it carries thinking blocks). Check
  `stop_reason`: `refusal` and `max_tokens` end the turn without running tools. Parallel tool
  results go back in one user message. Prompt caching on the system prompt and tool list.
- OpenAI: function tools with strict JSON schemas, streamed. Model IDs come from configuration,
  not code.
- Both: model IDs, max tokens and effort are configuration. The default for development is the
  cheap tier; reports are run on the mid tier.

## Out of scope (v1)

Real payment processors (payments are simulated in the database), customer-facing chat, email
sending (receipts go to an outbox table), a UI for switching between stores, voice.
