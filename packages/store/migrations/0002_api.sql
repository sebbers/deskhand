-- apps/api: demo sessions, MCP tokens, conversations (chains of runs), and what each run needs to
-- continue a conversation. Every row still belongs to a store (D13) and goes when the store is purged.

create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,     -- sha256 of the dh_session cookie; the token itself is never stored
  store_id uuid not null references stores(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_store on sessions (store_id);

-- D10: bearer tokens for POST /mcp. Only the sha256 is stored; scoped to one store, expire with it.
create table mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  store_id uuid not null references stores(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index conversations_store on conversations (store_id, created_at desc);

alter table runs
  add column conversation_id uuid references conversations(id) on delete cascade,
  -- D9 per-session rate limit counts runs by session (survives a store reset).
  add column session_id uuid references sessions(id) on delete set null,
  -- The staff message that started the run (also in its run_started event).
  add column request text,
  -- The whole provider-neutral Message[] when the run ended; the next run in the conversation
  -- continues from it. run_events stays the append-only trace (D8).
  add column messages jsonb;
create index runs_conversation on runs (conversation_id, started_at);
create index runs_session on runs (session_id, started_at);
-- One run in progress per conversation: a second POST /api/runs is a conflict, even when racing.
create unique index runs_one_active_per_conversation on runs (conversation_id)
  where status in ('running', 'awaiting_approval');

-- The approval card's structured facts (ActionPreview.details), so the approvals list can show them.
alter table pending_actions add column details jsonb;
