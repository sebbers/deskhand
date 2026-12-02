# Deskhand

A store admin with a built-in support agent, an MCP server and an eval suite. Work in progress.

Written by coding agents (Claude Code) and checked by its test suite. See docs/SPEC.md.

## API server (apps/api)

```sh
npm run db:migrate                       # DATABASE_URL, default postgres://localhost:5434/deskhand
DESKHAND_PROVIDER=fake npm run dev:api   # http://127.0.0.1:8280, no model key needed
```

Environment: `DATABASE_URL`, `PORT` (8280), `HOST` (127.0.0.1), `APP_ORIGIN` (http://localhost:5290),
`RUNS_PER_HOUR` (30), `TRUST_PROXY`, `NODE_ENV`, `DESKHAND_PROVIDER` / `DESKHAND_MODEL` / `DESKHAND_EFFORT`,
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
