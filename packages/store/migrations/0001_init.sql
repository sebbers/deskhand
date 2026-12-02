-- Deskhand schema. Money is integer cents (bigint). Every row belongs to a store (D13).
create extension if not exists pgcrypto;
create extension if not exists citext;

create table stores (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  is_demo boolean not null default false,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table customers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  email citext not null,
  name text not null,                 -- customer-authored (D6)
  created_at timestamptz not null default now(),
  unique (store_id, email)
);
create index customers_search on customers (store_id, lower(name) text_pattern_ops);

create table products (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  sku text not null,
  name text not null,
  kind text not null check (kind in ('desktop_license', 'webfont_subscription')),
  price_cents bigint not null check (price_cents >= 0),
  default_seats int not null default 1 check (default_seats > 0),
  unique (store_id, sku)
);

create table orders (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  number int not null,                -- human-facing, e.g. 1042; unique per store
  customer_id uuid not null references customers(id),
  total_cents bigint not null check (total_cents >= 0),
  currency text not null default 'USD',
  note text,                          -- customer-authored (D6)
  created_at timestamptz not null,
  unique (store_id, number)
);
create index orders_customer on orders (store_id, customer_id, created_at desc);

create table order_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  product_id uuid not null references products(id),
  quantity int not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  seats int not null check (seats > 0)
);

create table payments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  method text not null,               -- e.g. "visa •••• 4242"
  processor_ref text not null,
  captured_at timestamptz not null,
  unique (store_id, processor_ref)
);

-- D2: the sum per payment is checked in the service under a row lock on the payment.
create table refunds (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  payment_id uuid not null references payments(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  reason text not null,
  pending_action_id uuid,
  created_at timestamptz not null default now()
);
create index refunds_payment on refunds (payment_id);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  customer_id uuid not null references customers(id),
  product_id uuid not null references products(id),
  order_id uuid references orders(id),
  price_cents bigint not null check (price_cents >= 0),
  status text not null check (status in ('active', 'canceled')),
  cancel_at_period_end boolean not null default false,
  current_period_start date not null,
  current_period_end date not null,
  canceled_at timestamptz
);

create table licenses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  order_item_id uuid not null references order_items(id) on delete cascade,
  customer_id uuid not null references customers(id),
  key text not null,
  seats int not null check (seats > 0),
  status text not null check (status in ('active', 'revoked')),
  revoked_at timestamptz,
  unique (store_id, key)
);

create table activations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  license_id uuid not null references licenses(id) on delete cascade,
  machine text not null,              -- customer-authored (D6)
  activated_at timestamptz not null,
  deactivated_at timestamptz
);

create table credits (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  customer_id uuid not null references customers(id),
  amount_cents bigint not null check (amount_cents > 0),
  reason text not null,
  pending_action_id uuid,
  created_at timestamptz not null default now()
);

create table notes (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  customer_id uuid references customers(id),
  order_id uuid references orders(id),
  author text not null check (author in ('staff', 'agent')),
  body text not null,
  created_at timestamptz not null default now(),
  check (customer_id is not null or order_id is not null)
);

create table support_messages (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  customer_id uuid not null references customers(id),
  subject text not null,              -- customer-authored (D6)
  body text not null,                 -- customer-authored (D6)
  received_at timestamptz not null
);

create table outbox_emails (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  to_email citext not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now()
);

-- D3: one row per executed write. Same key + same input -> same result; different input -> conflict.
create table idempotency_keys (
  store_id uuid not null references stores(id) on delete cascade,
  key text not null,
  tool text not null,
  input_hash text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (store_id, key)
);

-- D8 runs and their append-only event log.
create table runs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  source text not null check (source in ('chat', 'eval')),
  provider text not null,
  model text not null,
  status text not null check (status in ('running', 'awaiting_approval', 'finished', 'failed', 'stopped')),
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  cost_micros bigint not null default 0,   -- millionths of a dollar
  turns int not null default 0,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index runs_store on runs (store_id, started_at desc);

create table run_events (
  run_id uuid not null references runs(id) on delete cascade,
  seq int not null,
  type text not null,
  payload jsonb not null,
  at timestamptz not null default now(),
  primary key (run_id, seq)
);

create function run_events_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('deskhand.purging', true) = 'on' then
    return old;
  end if;
  raise exception 'run_events is append-only';
end $$;
create trigger run_events_no_change before update or delete on run_events
  for each row execute function run_events_append_only();

-- D4/D10: a guarded call waits here. Approval executes exactly `input`.
create table pending_actions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  run_id uuid references runs(id) on delete cascade,
  source text not null check (source in ('chat', 'eval', 'mcp')),
  tool text not null,
  input jsonb not null,
  summary text not null,
  status text not null check (status in ('pending', 'approved', 'declined', 'executed', 'failed', 'expired')),
  confirmation_token_hash bytea,       -- MCP only
  expires_at timestamptz not null,
  decided_at timestamptz,
  decided_by text,
  result jsonb,
  created_at timestamptz not null default now()
);
create index pending_actions_open on pending_actions (store_id, status) where status = 'pending';
