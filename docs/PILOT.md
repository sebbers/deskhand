# Pilot plan: a support agent for Fieldmark Type

Fieldmark Type is the made-up store Deskhand runs on. This is the plan a forward-deployed
engineer would write before putting the agent in front of its support staff. It is a rehearsal:
the customer, the staff and the tickets are simulated, and every number below is either measured
by this repo's simulator or marked as not yet measured. Nothing here describes a real company.

The headings follow the usual arc of a customer pilot: qualify the use case, design the pilot,
capture a baseline, agree the measures, ship a first slice, roll out in phases, hand over.

## 1. The use case, and why it qualifies

**The work:** two or three people answer support email for an online font shop. Most messages
are about an order, a license or a subscription, and answering means looking the customer up in
the admin, checking a few records against the store's rules, sometimes taking an action (refund,
seat change, cancel), and writing back.

Four tests for whether this is worth a pilot:

| Test | Answer |
|---|---|
| Volume: is there enough of it? | Support messages arrive daily and most fall into a handful of repeating types (simulator categories, `PHASE3.md` step 2). |
| Complexity: is it more than a lookup, but bounded? | Each ticket needs 2–6 lookups and a rule check. The rules are written down (`SPEC.md`, store rules). |
| Measurability: can we tell if it worked? | Yes: each ticket has a right outcome, and time, steps and edits can be counted. |
| Readiness: can the team use it? | Staff already work in the admin; the agent sits in the same screen and proposes, they approve. |

**What kind of gain to expect.** Faster typing is a marginal gain: real, but hard to show in 30
days. The gain worth piloting for is structural: the lookup-and-draft part of a ticket stops
being a person's job, and the person's job becomes checking and approving. That change is
visible in the first weeks, per ticket.

**Out of scope for the pilot:** anything sent without a person approving it, phone or chat
support, and ticket types outside the simulator's categories.

## 2. Pilot design

- **Who:** the support staff (simulated here), with one of them as the owner (section 7).
- **What:** drafting replies to incoming support messages, in the qualified categories.
- **How long:** 30 days, with a check at day 10.
- **Level:** `draft_only` for the first phase (D18): the agent looks things up and drafts; it
  cannot refund, cancel or change anything.

## 3. Baseline (before day 1)

Without numbers from before the pilot there is nothing to compare against. For each category:

| Measure | Baseline | Source |
|---|---|---|
| Lookups a person needs per ticket | 2.6 on average, modelled (1.3 for vague messages to 4.7 for refunds inside the window) | Simulator by-hand reference path (step 2): a model of the work, not a measurement of staff |
| Screens opened per ticket | 3.5 on average, modelled (3.0 to 4.0 by ticket type) | Same |
| Time to first reply | not measured here | Needs a real desk; the simulator can't supply it |
| Share of tickets needing an action | 8 of 29 (28%), modelled | Simulator ticket set: the mix was written, not sampled from a real inbox |

In a real pilot the time measures come from the helpdesk's own timestamps for the four weeks
before the start.

## 4. Success measures (agreed before building)

| Measure | Target | Measured by |
|---|---|---|
| Right customer and records found | to be set after the first run | Simulator trace checks |
| Right action proposed, or none | to be set after the first run | Simulator state and trace checks |
| Replies sent unedited | to be set after the first run | D15: drafted text vs sent text |
| Replies stating something the tools didn't show | 0 | Simulator reply checks (D17) |
| Actions taken without approval | 0 | D4, D14; any such run fails |
| Cost per ticket | to be set after the first run | Run traces (D8) |

Targets are set from the first measured run, not guessed in advance, and then held fixed for
the pilot.

## 5. First slice

Step 1 of `PHASE3.md`: inbox, draft, approve-and-edit, at `draft_only`. It is useful on its own
and changes nothing in the store.

## 6. Rollout in phases

| Phase | Level | Moves on when |
|---|---|---|
| A. Supervised drafting | `draft_only` | Unedited-draft share and zero unsupported claims hold for two weeks |
| B. Actions with approval | `actions_with_approval` | Staff have approved drafts in every category; refund and cancel evals pass |
| C. Wider use | same | A new ticket category is added only with simulator tickets for it first |

Staff should expect it to feel slower for the first days while they learn to check drafts. That
dip is normal and is said out loud at the start.

## 7. Owner and hand-over

One staff member owns it after the pilot: they edit the store rules file, read the weekly
report, and decide when a category is ready for the next phase. They get a runbook
(`RUNBOOK.md`, step 5) and the rules in plain language, not in code.

## 8. Known ways this fails, and what guards each

| Failure | Guard |
|---|---|
| Reply says a refund happened when it didn't | D17; reply checks; the tool result is the only source |
| Customer text steers the agent | D6 untrusted wrapping; injection tickets in the simulator |
| Wrong customer when two share a name | Ambiguity tasks; the agent must ask |
| Staff approve without reading | Editable card shows the full text (D15); edit rate is watched: 0% edits for weeks is a warning, not a win |
| Costs creep | Spend cap and per-ticket cost in every report (D9) |
| License service is down (step 3) | The agent reports it and drafts nothing that depends on it |

## 9. Results

Not yet measured. Filled in after step 4, with the run date, models, and every failure listed.
