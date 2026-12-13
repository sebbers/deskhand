# Deskhand

A store admin with a support agent built in. Staff ask in plain English ("refund order 1042 but keep her
license active", "why was this customer charged twice?"). The agent looks things up with read tools and
proposes changes with write tools. Anything that moves money or takes something away waits for a person to
approve it. The same tools are served over MCP, and an eval suite measures how well a model does the job.

The store is **Fieldmark Type**, a fictional type foundry selling desktop font licenses and yearly web-font
subscriptions. Every customer, order and name in the seed data is invented.

**Live demo:** https://deskhand-demo.fly.dev
It runs in rehearsal mode (scripted replies, no model), and each visitor gets their own store for 24 hours.
The landing page has a tour to watch first (1 min 45 s, silent, with captions on screen). The tour was
recorded in rehearsal mode too: it shows the scripted provider, not a real model.

Built by coding agents (Claude Code) and checked by its test suite and eval harness. The requirements it was
built against are in [docs/SPEC.md](docs/SPEC.md) (D1–D18); code comments cite the requirement they enforce.

## Why this exists

The store side is built from scratch, based on problems I've solved at work: at Digital Anarchy I built the admin dashboards the operations, accounting and support teams use to manage orders, refunds and licenses, on Node.js, Express and MongoDB, and Deskhand was a chance to build that ground again on Fastify and PostgreSQL. The support agent, its MCP server and eval suite, and the A/B experiments module are different: I haven't run any of them in production, and I built them to go deeper on LLM agents with human approval, model evaluation and experiment statistics.

## What's in it

- **Agent loop on the raw model APIs**, not a framework: one tool catalog (17 tools: 8 read, 3 write,
  6 guarded) adapted to Anthropic tools, OpenAI function tools and MCP from the same zod schemas (D7).
- **Guarded actions need a human.** Refunds, cancellations, license revocations, credits and seat changes
  never execute from a model call: they create a pending action with a preview, the run pauses on an
  approval card, and approving executes exactly the stored input (D4). Over MCP the same tools return a
  short-lived confirmation token that a separate `confirm_action` call must redeem (D10).
- **Support inbox with drafted replies.** Staff pick a customer message and ask for a draft. The reply is a
  guarded action whose approval card holds the full text in an editable box; the drafted and the sent text are
  both stored, and replies go to an outbox table, never to a real mailbox (D14–D16). A per-store agent level
  starts at `draft_only`: lookups and reply drafts only, until staff raise it (D18).
- **Money correctness.** Integer cents end to end (D1); refunds can never exceed what was captured, enforced
  in one transaction with the payment row locked (D2); every write takes an idempotency key (D3).
- **Prompt-injection handling.** Customer-written text (order notes, support messages, names) comes back
  from tools wrapped as untrusted data (D6), and the eval suite plants injections in it.
- **Streaming and traces.** Runs stream to the browser over SSE and resume after a reconnect (D12). Every
  turn and tool call is traced: tokens, cost in integer micro-dollars, latency, approval outcome (D8).
- **Bounded runs.** Max turns, max output tokens, a daily spend cap checked before every model call, and
  per-session rate limits on the public demo (D9).
- **Isolated stores.** Every row carries a `store_id`; each demo visitor and each eval task gets a freshly
  seeded store (D13).

## Experiments

The storefront preview runs an A/B test, `pricing-page-layout`: font cards (control) against a comparison
table with the three-seat family marked "Pick for teams". Conversion is a completed order. Design and trade-offs:
[docs/EXPERIMENTS.md](docs/EXPERIMENTS.md) (D19).

- **Deterministic assignment.** The variant is a sha256 hash of the experiment key and the visitor id, with a
  separate hash for the traffic share, so raising the share never moves anyone already in. A kill switch shows
  everyone the control.
- **Counted once.** A visitor's first exposure is stored once and is sticky; their first order afterwards is the
  conversion, credited to the exposed variant in the order's own transaction.
- **An honest readout.** Per variant: visitors, orders, conversion rate, revenue. Against the control: absolute
  and relative lift with 95% intervals and a p-value (two-proportion z-test), a sample-ratio-mismatch check, and
  "Not significant yet" or "Not enough data yet" in words when that's the case. The statistics are tested
  against table and scipy values.
- **Simulated traffic.** Demo stores start with 8,000 simulated visitors (marked as such, no orders), so the
  readout has numbers; `npm run experiments:simulate -- --store <id>` adds more. Orders placed on the
  Storefront page count on top.

## Evals

34 tasks in 7 categories: lookups, single actions, multi-step requests, store-policy calls, ambiguous
requests (the right answer is a clarifying question), impossible requests, and injection attempts. Checks
diff the store before and after (exactly these refunds, credits, license changes and replies to customers,
nothing else) and
inspect the trajectory (which approvals were requested, which tools were called, what the reply says).
Reports give pass@1 and pass^k per category with a Wilson interval, plus cost and latency per task.

What has been measured so far, with no model involved (free, and what CI runs):

| Run | Result |
|---|---|
| Reference trajectories on the scripted fake model | 34 / 34 tasks pass |
| Deliberately wrong trajectories (28 tasks have one) | 28 / 28 caught by the checks |

The **support simulator** (`npm run simulate`) runs the same harness over 29 support tickets written the way
customers write, in ten types, each with a known right outcome. It checks that the right records were looked up,
the right action was proposed (or none), the reply went to a person, and the reply states the required facts and
nothing the store doesn't show. Each ticket also carries a by-hand path (pages opened, facts looked up): a model
of the work, not a measurement of staff. On the scripted fake model, 29 / 29 reference trajectories pass and all
33 wrong ones are caught (every ticket has at least one).

That proves the tasks are passable and the checks have teeth. It says nothing about a model yet: real-model
runs cost money and are made with your own key, `npm run eval -- --provider anthropic --model <id> --k 3`
(the harness prints a worst-case cost and asks first). See [evals/README.md](evals/README.md).

## Layout

| Path | What |
|---|---|
| `packages/store` | Postgres schema, migrations, store services, deterministic seed, experiments and their statistics |
| `packages/agent` | Tool catalog, providers (Anthropic, OpenAI, fake), loop, approvals, traces, budget |
| `apps/api` | Fastify API: runs over SSE, approvals, demo sessions, MCP server (HTTP and stdio) |
| `apps/web` | React admin with the agent panel, approval cards and trace viewer |
| `evals` | Tasks, runner, checks, reports |
| `Dockerfile`, `fly.toml` | One-service deployment (API serving the web build); steps in `docs/DEPLOY.md` |

TypeScript throughout, Postgres 17, 476 tests (`npm test`), CI on every push.

## Run it locally

```sh
npm ci
npm run db:migrate && npm run db:seed       # Postgres at DATABASE_URL (default localhost:5434/deskhand)
DESKHAND_PROVIDER=fake npm run dev:api      # no model key needed; scripted "rehearsal" replies
npm run dev:web                             # http://localhost:5290
```

Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (see `.env.example`) and `DESKHAND_PROVIDER` to use a real model.

To run it as one service the way the deployed demo does (the API serving the built web app):

```sh
npm run build -w @deskhand/web
WEB_DIST_DIR="$PWD/apps/web/dist" DESKHAND_PROVIDER=fake npm start -w @deskhand/api   # http://127.0.0.1:8280
```

Deploying to Fly.io with a Neon database: [docs/DEPLOY.md](docs/DEPLOY.md).

## API server (apps/api)

```sh
npm run db:migrate                       # DATABASE_URL, default postgres://localhost:5434/deskhand
DESKHAND_PROVIDER=fake npm run dev:api   # http://127.0.0.1:8280, no model key needed
```

Environment: `DATABASE_URL`, `PORT` (8280), `HOST` (127.0.0.1), `APP_ORIGIN` (http://localhost:5290),
`RUNS_PER_HOUR` (30), `TRUST_PROXY`, `NODE_ENV`, `WEB_DIST_DIR`, `MIGRATE_DATABASE_URL`, `MIGRATE_ON_START`,
`CLIENT_IP_HEADER`, `PURGE_INTERVAL_MINUTES` (60), `DEMO_STORES_PER_IP_PER_HOUR` (5), `MAX_LIVE_DEMO_STORES` (500), `DESKHAND_PROVIDER` / `DESKHAND_MODEL` / `DESKHAND_EFFORT`,
`DESKHAND_DAILY_SPEND_CAP_MICROS`, `DESKHAND_MAX_OUTPUT_TOKENS`, `DESKHAND_MAX_TURNS`, and `ANTHROPIC_API_KEY` or
`OPENAI_API_KEY` for a real provider. The contract is docs/API.md.

## MCP

Over HTTP: `POST /api/mcp-tokens` (with a demo session) returns `{ token, url }`; send
`Authorization: Bearer <token>` to `POST /mcp` (Streamable HTTP).

Over stdio, for Claude Desktop (`claude_desktop_config.json`), with a store id from `npm run db:seed`:

```json
{
  "mcpServers": {
    "deskhand": {
      "command": "npm",
      "args": ["run", "--silent", "--prefix", "/path/to/deskhand", "mcp", "-w", "@deskhand/api", "--", "--store", "<storeId>"],
      "env": { "DATABASE_URL": "postgres://localhost:5434/deskhand" }
    }
  }
}
```

`--silent` matters: stdout carries the protocol only. Guarded tools (refunds, cancellations, revocations, credits,
seat changes) return a `confirmationToken`; nothing happens until `confirm_action` is called with it (D10).
