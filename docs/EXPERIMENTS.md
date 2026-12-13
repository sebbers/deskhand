# Experiments

A small A/B testing module on the Fieldmark Type storefront: deterministic assignment, exposures and
conversions counted once per visitor, and a readout in the admin with lift, a 95% interval and a
sample-ratio check. It is one experiment wired end to end, not a framework. Requirement D19 in `SPEC.md`.

Built by coding agents (Claude Code), like the rest of Deskhand.

## The experiment

`pricing-page-layout` on the storefront preview's pricing page (`/storefront` in the admin):

| Variant | What the visitor sees |
| --- | --- |
| `cards` (control) | one card per font with its price and a Buy button |
| `comparison` | one table with license type, seats and price, the three-seat family marked "Pick for teams" |

The conversion is a completed order: the checkout on that page creates a real order, payment (simulated, as
everywhere in Deskhand), and license or subscription in the store. Staff and the agent see it like any other
order.

Demo stores and `npm run db:seed` start with the experiment already running and 8,000 simulated visitors over
the last 14 days, so the readout has something to show. Visits and orders made on the storefront page add to
those numbers.

## Design

### Assignment

`assignVariant(experiment, unitId)` is a pure function. The unit is the storefront visitor id (kept in the
browser's localStorage; "New visitor" makes a new one).

- **Taking part:** `sha256("<key>:traffic:<unit>")`, first 32 bits as a number in [0, 1), times 100, below
  `trafficPercent`.
- **Variant:** `sha256("<key>:variant:<unit>")`, the same way, against the cumulative weights.
- **Stopped:** everyone gets the control (the first variant) and nothing is recorded.

Why hash rather than store an assignment on first sight: the answer is the same on every request and every
server with nothing to look up, and it is testable without a database. The experiment key is part of the hash,
so two experiments split the same visitors independently.

Why two hashes: with one, raising the traffic share from 30% to 60% would move some visitors from one variant to
another. With a separate traffic hash, everyone in at 30% is still in at 60% with the same variant
(`experiments.test.ts` checks this for 20,000 units).

### Exposures

`exposeUnit(ctx, { surface, unitId })` runs when the page is rendered (`POST /api/storefront/visit`). For each
running experiment on that surface it stores the visitor's first exposure, with the variant shown. The primary
key `(experiment_id, unit_id)` makes it once per visitor, and `on conflict do nothing` makes concurrent first
visits safe (one row; every request renders the stored variant).

Exposures are **sticky**: once a visitor has a row, they keep that variant even if the traffic share is lowered
later. The alternative (re-hash every time) would move visitors out mid-experiment and muddle the counts.

Exposure is recorded on render, not on assignment, so a visitor counts only if they saw the variant. Here the two
are the same request; on a real site the exposure event should fire where the variant is actually shown.

### Conversions

`placeStorefrontOrder` calls `recordOrderConversion` inside the order's transaction: an order and its conversion
commit or roll back together. One SQL statement inserts a conversion for every running experiment the visitor was
exposed to, credited to the **exposed** variant (copied from the exposure row, never recomputed), with
`on conflict do nothing` so only the first order counts. A foreign key to the exposure means a visitor who never
saw the experiment can't convert in it. The checkout itself takes an idempotency key (D3), so a double submit is
one order and one conversion.

The metric is therefore "share of exposed visitors who placed at least one order". Revenue per variant is shown
as context, but the test is on the conversion rate.

### Kill switch and traffic

`POST /api/experiments/:key/settings` (the Stop / Resume button and the traffic select on the Experiments page).
Stopping shows everyone the control and stops recording exposures and conversions, so the readout freezes at the
moment it was stopped. These are staff settings through the API, like the agent level; no agent tool can change
an experiment.

## The readout

`getExperimentReadout(ctx, key)` (`services/experiments.ts`), with the maths in `services/experiment-stats.ts`.

- **Per variant:** exposures, conversions, conversion rate, revenue, and how many exposures are simulated.
- **Each variant against the control:** absolute lift (percentage points), relative lift, a 95% confidence
  interval for each, and a two-sided p-value.
  - Absolute: a two-proportion z-test with the unpooled standard error
    `sqrt(pA(1-pA)/nA + pB(1-pB)/nB)`, and the interval `diff ± 1.96 × SE`. The test and the interval use the same
    standard error, so "significant" and "the interval excludes zero" always agree. (The textbook pooled test
    gives a slightly different p-value near the boundary and can disagree with the interval; consistency on the
    page mattered more.)
  - Relative: the delta method on `log(pB/pA)`, then exponentiated, so the interval is asymmetric as it should
    be.
- **Not enough data:** below 100 visitors or 5 orders in any variant, the normal approximation isn't trusted and
  the readout says "Not enough data yet" instead of showing a lift.
- **Not significant:** when the interval includes zero, the page says "Not significant yet" in words, next to
  the numbers.
- **Sample-ratio mismatch (SRM):** a chi-square goodness-of-fit test of exposures against the configured weights.
  Below p = 0.001 the headline becomes a warning that the results can't be trusted, whatever the lift says. A
  mismatch means something drops or double-counts visitors in one arm (a redirect, a bot filter, a crash on one
  layout), and that bias usually also hits the conversion rate.

Tests check the maths against known values: normal and chi-square critical values, scipy's `chi2.sf` and
`chisquare`, and a worked two-proportion example (200/1000 against 250/1000: z = 2.682, p = 0.0073,
95% CI +1.35 to +8.65 points).

## Simulated traffic

`simulateExperimentTraffic` (`seed/experiments.ts`) sends simulated visitors through the real `assignVariant`, so
the split and the SRM check behave as with real visitors. Each one arrives at a time over the experiment's days
(fewer at night and at weekends), converts with its variant's true rate (demo: 3.0% cards, 3.8% comparison), and
if it converts does so within three days at the price of a catalog product.

Simulated rows are marked `simulated` and have no order row, so the store's orders, refunds and eval fixtures are
untouched. The readout says how many visitors are simulated.

The demo uses a fixed seed, so every demo store shows the same draw: +0.99 points (+35%), 95% CI +0.21 to +1.78
points, p = 0.013. The true lift is +0.8 points (+27%); across seeds 1–12 the observed lift ran from +0.6 to +1.5
points and one seed in twelve fell short of significance. Arrival times draw from their own random stream, so the
result doesn't change with the day a store is seeded.

To add traffic to a store yourself:

```sh
npm run db:seed                                   # prints a store id; includes the experiment
npm run experiments:simulate -- --store <id> --visitors 4000 --rates cards=0.03,comparison=0.045
```

## Trade-offs and what's left out

- **Fixed-horizon test, read continuously.** The readout updates on every visit, and someone who checks it daily
  and stops at the first "significant" inflates the false-positive rate well beyond 5%. The fix is to fix the
  sample size in advance (a power calculation) or use a sequential method (always-valid p-values, or alpha
  spending). Neither is built; the page shows the interval so its width is visible.
- **One metric, no guardrails.** Conversion is the only tested metric. Revenue per visitor, refund rate and
  support messages per order would be the guardrails for a pricing-page change; revenue is shown but not tested.
- **No multiple-comparison correction.** With more than two variants each is compared with the control at 95%.
- **Visitor id in localStorage.** Clearing storage or switching device makes a new visitor. Logged-in customers
  would be keyed by customer id instead.
- **No targeting or mutual exclusion.** Every visitor on the surface is eligible, and experiments on one surface
  overlap independently (by the key in the hash).
- **Experiments are defined in code** (seed or `defineExperiment`), not from the admin.
