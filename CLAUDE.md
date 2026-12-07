# Deskhand

Read docs/SPEC.md first. Requirements are numbered D1–D18; cite them in code comments where a
rule is enforced and name the test that checks it.

## Rules
- All code here is written by coding agents (Claude Code). Never describe any of it as hand-written.
- Money is integer cents end to end (D1). No floats, no `toFixed` on money except when formatting for display.
- Store code takes `storeId` on every query (D13). Services use `ctx.now`, never `Date.now()` or `new Date()`.
- SQL lives in packages/store/src (services and queries). Other packages call services; they don't build queries,
  except packages/agent's run/trace/pending-action tables, which live in packages/agent/src/db.ts.
  Exceptions: apps/api/src/db (sessions, MCP tokens) and evals/src/{snapshot,setup}.ts (read-only snapshots and
  task setup on eval stores).
- Tool input schemas: zod v4, every field required, `.nullable()` for optional, integer cents (see packages/agent/src/types.ts).
- Customer-written text in tool results goes through `untrusted()` (D6).
- Tests never call a real model API and never need an API key. Use the fake provider or a mocked SDK client.
- API keys come from the environment only and are never logged or stored (D11).

## Local setup
- Postgres 17 at localhost:5434 (user `s`, no password). Dev database `deskhand`. Tests create a fresh database per file
  via `@deskhand/store/testing` (TEST_DATABASE_URL overrides the admin URL).
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run format:check` must pass before a track reports done.
