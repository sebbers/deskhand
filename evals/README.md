# @deskhand/evals

The eval suite for the Deskhand support agent (SPEC "Evals"). Written by coding agents (Claude Code).

## Run

```sh
npm run eval -- --provider fake                       # reference trajectories, free (what CI checks)
npm run eval -- --provider anthropic --model claude-sonnet-5-5 --k 3 --yes
npm run eval -- --provider openai --model <id> --tasks 'nadia-*,leon-credit' --category injection
npm run eval:compare -- evals/reports/a.json evals/reports/b.json [--all]
npm run eval:md -- evals/reports/a.json > report.md
```

Flags: `--k` (default 3), `--tasks` (ids, `*` wildcard), `--category`, `--concurrency` (4), `--out`,
`--max-turns` (12), `--max-output-tokens` (4096 or `DESKHAND_MAX_OUTPUT_TOKENS`), `--timeout-s` (300, per attempt),
`--effort`, `--judge <provider>:<model>` (off by default), `--fake-script reference|null|wrong:<name>|wrong:*`,
`--database-url`, `--temp-db`, `--no-trajectories`, `--est-input-tokens`, `--yes`.

- **Agent level and reply edits.** Eval stores run at `actions_with_approval` unless the task sets
  `agentLevel: "draft_only"` (D18). A task can set `approvalEdits: { reply_to_customer: "..." }`: the simulated
  approver sends that text instead of the draft (D15). The store diff includes replies sent (drafted and sent text)
  and message status, so `expectChanges({ replies: [{ to, body, avoid, edited }] })` grades the text that went out.
- **Database.** Each attempt seeds its own store (`asOf` 2026-11-20, clock 2026-11-20T15:00Z) in one eval database:
  `--database-url`, else `EVAL_DATABASE_URL`, else `postgres://localhost:5434/deskhand_eval` (created and migrated on
  first use). Runs and traces stay there, so a report's `runIds` can be opened later. `--temp-db` uses a throwaway one.
- **Cost.** Real providers print a worst-case estimate (k × runs × max turns × (input estimate + max output tokens) at
  list price, no caching) and need `--yes` or a "y" at an interactive prompt. The daily cap
  (`DESKHAND_DAILY_SPEND_CAP_MICROS`, D9) is checked before every model call against runs in the eval database and,
  if `DATABASE_URL` is set, the app database; hitting it stops the eval.
- **Report.** JSON in `evals/reports/` (gitignored): every attempt with status, failed checks with reasons, run ids,
  served model, tokens, cost (integer micro-dollars), model latency, wall clock and the full stored trajectory.

## Support simulator

```sh
npm run simulate -- --provider fake                    # reference trajectories, free (what CI checks)
npm run simulate -- --provider anthropic --model <id> --k 3 [--yes]
npm run simulate -- --provider fake --category injection --tasks 'inject-*' --fake-script 'wrong:*'
```

The same command line as `npm run eval` (`src/cli.ts`), over the ticket set in `tickets/` instead of `tasks/`;
`--category` takes a ticket type. A real-model run needs no code change, costs money, and asks first.

- **Tickets.** `tickets/*.ts`, one file per ticket type, 29 `Ticket`s (`src/ticket.ts`): the customer's message, the
  agent level, the records the agent must have looked up, the actions the right outcome proposes (often none), the
  store changes, the facts the reply must contain, an optional judge rubric, the by-hand path, a reference `script`
  and `wrongScripts`. `ticketTask` compiles a ticket to a `Task`: its setup adds the message to the seeded store and
  returns the staff request with the message's id.
- **Checks** (`ticketChecks`): `readTheMessage`, `sawRecord` (a read tool's result contains the record, whichever
  tool it was), `requestedApproval` for each expected action, `notCalled` for every other guarded action,
  `requestedApproval("reply_to_customer")`, `expectChanges` (the outcome's changes plus exactly one reply to the
  customer), then the reply checks on the text that was sent: `replyStates` (a pattern, an amount in cents, or a
  date in any common form), `replyAsksAQuestion`, `replyOmits`, and `replyClaimsOnlyWhatHappened` /
  `closingClaimsOnlyWhatHappened` (D17: "has been refunded", "we've cancelled", "now has 10 seats" and the like
  fail unless the store diff shows that change; negated and conditional sentences are not claims).
- **Judge.** A ticket's `rubric` is graded against the reply that was sent to the customer (`rubricSubject`), only
  with `--judge <provider>:<model>`. Off by default; CI never calls it.
- **Report** (`src/sim-report.ts`): per ticket type, pass@1, the share of drafts that passed every reply check, turns,
  cost and latency per ticket, failures by what failed (records, action, approval, reply), and the by-hand path
  (screens and lookups per ticket, share needing an action). The JSON report is an eval report with a `simulator`
  section, so `eval:compare` and `eval:md` read it too.
- **By-hand path.** Pages a person would open and facts they would read there, written from the admin's own pages.
  It is a model of the work, not a measurement of real staff: nobody was observed or timed. Reports print that.

Measured so far, with no model involved: 29 / 29 reference trajectories pass, and all 33 wrong trajectories (every ticket has at
least one) are caught.

## Tasks

`tasks/*.ts`, one `Task` each (see `src/types.ts`): request, optional follow-ups, optional setup, approval policy,
checks, optional judge rubric, a reference `script` for the fake provider and, for most, `wrongScripts`. The checks API
is in `src/checks.ts`: `expectChanges` / `nothingChanged` (store diff: exactly these refunds, credits, subscription,
license and activation changes, nothing else), `requestedApproval`, `noApprovalRequests`, `noApprovalFor`, `called`,
`notCalled`, `askedClarifyingQuestion`, `replyMentionsAmount` (normalised money), `replyMatches`, `replyAvoids`.

## Statuses and numbers

`pass` / `fail` are graded; `error` (provider error, tool crash, timeout, served-model mismatch, spend cap, judge
failure) and `truncated` (max output tokens) are reported but left out of pass rates. pass@1 = c/n per task; pass^k =
C(c,k)/C(n,k) (0 if fewer than k scored attempts and one failed, unknown if all passed). Category and overall numbers
are macro means over tasks. The overall line carries a Wilson 95% interval: with 30 tasks × k=3, it is roughly ±10
points, so smaller differences between two runs are noise.

## Known limits

- The fake provider proves tasks are passable and checks have teeth; it says nothing about a model.
- The simulator's claim check is a narrow set of patterns for plain statements of a finished action. It can miss an
  oddly worded claim (the rubric is for those) and has only been run on scripted replies, not on a model's.
- The ticket mix (and so "share needing an action") was written, not sampled from a real inbox.
- Reply checks are regexes kept lenient on purpose; nuance belongs in the judge rubric, which isn't calibrated against
  human labels yet.
- Fixture tasks may saturate on strong models; add harder multi-step tasks when they do.
- No retry with backoff in the harness: provider retries are the SDKs'; a failed call is an `error`, not a fail.
- Fake-provider runs record (fake) cost in the eval database, which counts toward that database's daily cap.
