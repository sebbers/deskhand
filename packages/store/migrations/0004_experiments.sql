-- Experiments (D19): deterministic variant assignment, exposures and conversions counted once per
-- unit (a storefront visitor), and a readout in the admin. docs/EXPERIMENTS.md explains the design.

-- One experiment per (store, key). `variants` is [{ "key", "name", "weight" }], weights summing to
-- 100; the first variant is the control. `status = 'stopped'` is the kill switch: everyone sees the
-- control and nothing new is recorded. `traffic_percent` is the share of units that take part.
create table experiments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text not null,
  description text not null default '',
  surface text not null,              -- where it renders, e.g. 'pricing_page'
  status text not null check (status in ('running', 'stopped')),
  traffic_percent int not null check (traffic_percent between 0 and 100),
  variants jsonb not null,
  started_at timestamptz not null,
  stopped_at timestamptz,
  unique (store_id, key)
);

-- First exposure of a unit to an experiment. The primary key makes it once per unit; the variant
-- recorded here is the one the unit keeps (sticky) and the one its conversion is credited to.
create table experiment_exposures (
  store_id uuid not null references stores(id) on delete cascade,
  experiment_id uuid not null references experiments(id) on delete cascade,
  unit_id text not null check (length(unit_id) between 1 and 100),
  variant text not null,
  exposed_at timestamptz not null,
  simulated boolean not null default false,
  primary key (experiment_id, unit_id)
);
create index experiment_exposures_store on experiment_exposures (store_id, experiment_id, variant);

-- First conversion (a completed order) of an exposed unit. The foreign key on the exposure means a
-- unit that never saw the experiment can't convert in it; the primary key counts it once.
-- Simulated conversions (seed traffic) have no order row.
create table experiment_conversions (
  store_id uuid not null references stores(id) on delete cascade,
  experiment_id uuid not null,
  unit_id text not null,
  variant text not null,
  order_id uuid references orders(id) on delete set null,
  value_cents bigint not null check (value_cents >= 0),
  converted_at timestamptz not null,
  simulated boolean not null default false,
  primary key (experiment_id, unit_id),
  foreign key (experiment_id, unit_id) references experiment_exposures (experiment_id, unit_id) on delete cascade
);
