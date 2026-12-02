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

- **Database.** Each attempt seeds its own store (`asOf` 2026-11-20, clock 2026-11-20T15:00Z) in one eval database:
  `--database-url`, else `EVAL_DATABASE_URL`, else `postgres://localhost:5434/deskhand_eval` (created and migrated on
  first use). Runs and traces stay there, so a report's `runIds` can be opened later. `--temp-db` uses a throwaway one.
- **Cost.** Real providers print a worst-case estimate (k × runs × max turns × (input estimate + max output tokens) at
  list price, no caching) and need `--yes` or a "y" at an interactive prompt. The daily cap
  (`DESKHAND_DAILY_SPEND_CAP_MICROS`, D9) is checked before every model call against runs in the eval database and,
  if `DATABASE_URL` is set, the app database; hitting it stops the eval.
- **Report.** JSON in `evals/reports/` (gitignored): every attempt with status, failed checks with reasons, run ids,
  served model, tokens, cost (integer micro-dollars), model latency, wall clock and the full stored trajectory.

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
- Reply checks are regexes kept lenient on purpose; nuance belongs in the judge rubric, which isn't calibrated against
  human labels yet.
- Fixture tasks may saturate on strong models; add harder multi-step tasks when they do.
- No retry with backoff in the harness: provider retries are the SDKs'; a failed call is an `error`, not a fail.
- Fake-provider runs record (fake) cost in the eval database, which counts toward that database's daily cap.
