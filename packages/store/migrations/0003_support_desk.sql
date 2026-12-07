-- Phase 3 step 1: the draft-reply flow (D14-D18).

-- D18: how much the agent may do in this store.
--   draft_only             read tools and reply_to_customer only
--   actions_with_approval  every tool; guarded ones still wait for a person (D4)
-- Stores that exist when this migration runs keep today's behaviour (actions_with_approval).
-- Stores created afterwards start at draft_only unless the creator says otherwise.
alter table stores
  add column agent_level text not null default 'actions_with_approval'
    check (agent_level in ('draft_only', 'actions_with_approval'));
alter table stores alter column agent_level set default 'draft_only';

-- D16: a message is open, answered (who and when) or closed without a reply.
alter table support_messages
  add column status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  add column answered_by text,
  add column answered_at timestamptz,
  add column closed_by text,
  add column closed_at timestamptz,
  add constraint support_messages_status_fields check (
    (status = 'open' and answered_at is null and closed_at is null)
    or (status = 'answered' and answered_at is not null and answered_by is not null and closed_at is null)
    or (status = 'closed' and closed_at is not null and closed_by is not null and answered_at is null)
  );
create index support_messages_store_status on support_messages (store_id, status, received_at desc);

-- D14/D15: one row per reply sent. drafted_body is what the agent proposed, sent_body is what the
-- approver sent (the same text when they changed nothing). outbox_email_id is the queued email;
-- it is null only for seeded history (replies that predate the store's outbox).
create table support_replies (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  message_id uuid not null references support_messages(id) on delete cascade,
  pending_action_id uuid,              -- the approval it went through, when there was one (D4)
  outbox_email_id uuid references outbox_emails(id) on delete set null,
  to_email citext not null,
  subject text not null,
  drafted_body text not null,
  sent_body text not null,
  edited boolean generated always as (drafted_body <> sent_body) stored,
  sent_by text not null,
  created_at timestamptz not null default now(),
  -- D16: a message is answered at most once.
  unique (message_id)
);
create index support_replies_store on support_replies (store_id, created_at desc);
