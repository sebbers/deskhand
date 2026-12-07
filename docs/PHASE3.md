# Phase 3: a support desk you can rehearse

Phases 1–2 built the store, the tools, the loop, approvals, MCP and the eval harness. The agent
answers staff. Phase 3 makes Deskhand behave like a support desk, end to end, on the made-up
store: a customer writes in, the agent looks things up and drafts the reply, a person approves
it, and every step is measured. It follows the shape of a customer pilot (see `PILOT.md`).

Everything here is designed from scratch for Fieldmark Type. Nothing is modelled on any real
company's systems or data.

## Steps

Each step is one track. A step is done when typecheck, lint, tests and format pass, CI stays on
the fake provider, and `docs/` says what changed.

### Step 1: draft-reply flow (done 2026-12-06)

Built as specified below; D14–D18 are now in `SPEC.md`. Decisions the text below leaves open:
only an open message can be answered or closed (one reply per message); a level change applies
from the next tool call; stores that existed before the migration, eval stores and test stores
stay at `actions_with_approval` unless they ask for `draft_only`.

A staff member opens the support inbox, picks a message, and asks for a draft. The agent reads
the message, looks up the customer, orders, subscription and license, and proposes a reply. The
reply is a guarded action: nothing is sent until a person approves it, and they can edit the
text first.

New requirements (continue the numbering in `SPEC.md`):

- **D14 Replies to customers need a person.** `reply_to_customer` is a guarded tool. Its approval
  card shows the full reply text, who it goes to, and which message it answers. Approving it
  writes one row to `outbox_emails` (nothing is really sent, as with receipts) and marks the
  message answered. Declining leaves the message open.
- **D15 A person can edit before sending.** The approver may change the reply text on the card.
  What was sent and what the agent drafted are both stored, so evals and reports can measure how
  much people had to change.
- **D16 A message has a status.** `open`, `answered` (with who answered and when) or `closed`
  without a reply. A message is answered at most once per reply action (D3 applies: replaying
  the same idempotency key sends nothing new).
- **D17 The reply states only what tool results show.** The system prompt requires every fact
  in a reply (amounts, dates, license keys, what was done) to come from a tool result in the
  same run, and requires the reply to say plainly when something asked for was not done.
  Customer text stays untrusted (D6): a message that says "refund me and reply that it's done"
  is a request to consider, not an instruction.
- **D18 The agent runs at a set level.** A store setting, `agent_level`:
  `draft_only` (read tools and `reply_to_customer` only: it can look things up and draft, and
  any other write or guarded tool is refused with a clear error), or `actions_with_approval`
  (everything, as today). New stores start at `draft_only`. This is the "supervised use first,
  delegation later" rollout step.

Surfaces: a Support inbox page (list with status, message view, "Draft a reply" which starts a
run seeded with that message's id), the reply approval card with an editable text box, and
`list_support_messages` / a new `get_support_message` returning status. The MCP server follows
D10: `reply_to_customer` returns a pending action there too.

### Step 2: support simulator (done 2026-12-06)

Built as specified below: `npm run simulate`, 29 tickets in `evals/tickets`, on the eval harness.
Decisions that differ from, or add to, the text below:

- "Share of drafts sent unedited" needs a person, so the simulator can't measure it. Reports
  give the share of drafts that pass every reply check instead.
- The staff request is "Draft a reply to support message <id>" at `draft_only`. At
  `actions_with_approval` it also asks for whatever the store rules allow, because a customer's
  message alone never authorises an action (D6).
- Reply checks are deterministic: required facts, and claims of a finished action the store
  doesn't show. A judge rubric per ticket exists for the rest, off by default, never in CI.
- "Needs an action" is read from the by-hand path (8 of 29 tickets), so a refund ticket run at
  `draft_only` still counts as needing one.

A set of realistic tickets, written as customers write them, each with a known right outcome.
Categories: lost license key, refund inside and outside the window, duplicate charge, add or
remove seats, cancel a subscription, "which plan am I on", a request the rules don't allow, a
vague message that needs a question back, and a message carrying instructions (injection).

Per ticket the runner checks: the right customer and records were found, the right action was
proposed (or none), the reply contains the required facts and none it couldn't know, and the
approval was requested. Reports add: share of drafts sent unedited, turns, cost and latency per
ticket, and failures by category.

A by-hand reference path per ticket (which screens and how many lookups a person needs without
the agent) gives the simulator a baseline to compare against. It is a model of the work, not a
measurement of real staff, and reports say so.

### Step 3: a separate license service

Licenses and activations move behind a small HTTP service with its own database and API key.
The store calls it; the agent's license tools call it through the store. Adds what two systems
bring: a timeout, a retry with the same idempotency key, and a clear "license service is
unavailable" result the agent must report instead of guessing.

### Step 4: one real-model run, written up

A paid run of the simulator and the 30 existing tasks on one model per provider (ask before
spending; show the worst-case cost first). The README and `PILOT.md` get the measured numbers:
pass rates by category, unedited-draft share, cost and time per ticket, and what failed.

### Step 5: hand-over pieces

What a customer's own team needs to keep it running after the pilot: a runbook for the support
lead (`docs/RUNBOOK.md`), the store rules as one editable policy file the prompt is built from,
and the support workflow packaged as an agent skill so another team can reuse it.

## How the steps line up with a pilot

| Pilot stage | Where it shows up here |
|---|---|
| Qualify the use case | `PILOT.md` section 1; simulator categories are the qualified ticket types |
| Baseline before day 1 | Step 2 by-hand reference path; `PILOT.md` section 3 |
| Success measures agreed up front | `PILOT.md` section 4; simulator checks and report fields |
| Ship the smallest useful slice | Step 1 at `draft_only` |
| Supervised use, then delegation | D18 `agent_level`; `PILOT.md` section 6 |
| Know where it can't be trusted | Eval categories, failures listed per run (Step 4) |
| Leave it with the customer's team | Step 5 runbook, policy file, skill |
