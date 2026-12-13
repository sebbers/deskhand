# Deploying the public demo (Fly.io + Neon)

One service on Fly.io serves the web app and the API from the same origin. The database is a Neon
Postgres project. The demo runs in rehearsal mode: the scripted fake provider, no model, no key, no
model fees. Each visitor gets their own demo store.

Nothing here has been deployed by the agents that wrote it. The image was built and run locally
(see "What was checked"); the Fly and Neon steps are for the owner to run and have not been run.

## What gets deployed

| Piece | Where | Notes |
|---|---|---|
| `Dockerfile` | Fly builds it | Node 22 (Alpine). Web app built with Vite, runtime dependencies only, runs as the `node` user. About 400 MB unpacked. |
| `fly.toml` | Fly | One `shared-cpu-1x` machine with 512 MB in `sjc`. Stops when idle, starts on the next request. Health check `GET /api/health`. Migrations run as the release command. |
| Database | Neon | One project, one database. TLS required. |

The server runs the TypeScript sources with `tsx` instead of a compiled build. The workspace
packages export their `.ts` files directly and the tests, the evals and the dev server all run
them that way; a compiled build would mean changing how three packages are exported and where
migrations are found, for a start-up gain of about a second. `tsx` is a runtime dependency of the
API and store packages for this reason.

## Before you start

- A Fly.io account with `flyctl` installed and `fly auth login` done. Fly needs a payment card.
- A Neon account.
- Pick an app name. `fly.toml` says `deskhand-demo`; change the `app` line to any free name. It
  becomes `https://<app>.fly.dev`.

## Steps

1. **Create the database.** In the Neon console create a project in the AWS region closest to San
   Jose (US West). Open "Connect" and copy the connection string with **connection pooling turned
   off** (the host has no `-pooler` in it). It looks like
   `postgresql://USER:PASSWORD@ep-xxxx.us-west-2.aws.neon.tech/neondb?sslmode=require`.
   Change `sslmode=require` to `sslmode=verify-full`: the driver treats both the same today
   (encrypted, certificate checked) and prints a warning for `require`.

2. **Create the Fly app without deploying.** From the repository root:

   ```sh
   fly launch --no-deploy --copy-config --name <app> --region sjc
   ```

   `--copy-config` keeps this repository's `fly.toml`. Decline any offer to add a Postgres or
   Redis database. If `fly launch` rewrites `fly.toml`, compare it with the committed one
   (`git diff fly.toml`) and keep the committed settings.

3. **Set the secret.** The connection string holds the database password; it goes in a Fly secret
   and never in `fly.toml` or the repository.

   ```sh
   fly secrets set DATABASE_URL='postgresql://USER:PASSWORD@ep-xxxx.us-west-2.aws.neon.tech/neondb?sslmode=verify-full'
   ```

4. **Deploy, with one machine.**

   ```sh
   fly deploy --ha=false
   ```

   `--ha=false` matters. Fly otherwise starts two machines, and this app keeps running agent
   runs and the per-visitor quota in memory, so it must be a single machine. If two were
   created, run `fly scale count 1`.

   The release command runs the migrations first; the deploy stops if they fail.

5. **Check it.**

   ```sh
   curl https://<app>.fly.dev/api/health        # {"ok":true}
   fly status                                   # one machine, checks passing
   fly logs
   ```

   Then open `https://<app>.fly.dev`, start a demo store, open Support, ask for a draft, edit it
   and approve it. Reload on a page such as `/support` to confirm deep links work. Leave it for
   ten minutes and open it again to see the cold start.

6. **Fill in the README.** Put the URL on the "Live demo" line.

## Settings

Set in `fly.toml` (not secret):

| Variable | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Secure session cookie, HSTS. |
| `HOST`, `PORT` | `0.0.0.0`, `8080` | Fly reaches the machine on its internal port. |
| `WEB_DIST_DIR` | `/app/apps/web/dist` | Turns on serving the built web app. Unset in development and tests. |
| `DESKHAND_PROVIDER` | `fake` | Rehearsal mode. |
| `TRUST_PROXY` | `true` | Fly terminates TLS; the server reads `X-Forwarded-Proto` to know the request was https. |
| `CLIENT_IP_HEADER` | `fly-client-ip` | The visitor's address for the demo-store quota. Fly sets this header itself. `X-Forwarded-For` is not used for the quota because a client can add to it. |
| `MIGRATE_ON_START` | `true` | No release command (the Free plan allows 3 Machines); the server migrates on boot under an advisory lock. |
| `MAX_LIVE_DEMO_STORES` | `300` | See "Storage". |

Set as secrets: `DATABASE_URL`, and `MIGRATE_DATABASE_URL` only if you use two URLs (below).

Not needed: `APP_ORIGIN` (the web app and API share an origin, and same-origin requests always
pass the Origin check).

## Neon

- **TLS.** The connection string carries `sslmode`; the driver encrypts and checks the
  certificate. Nothing else to configure.
- **One URL or two.** Migrations take a session-level advisory lock, which does not work through
  Neon's pooled endpoint (PgBouncer in transaction mode). The steps above use the **direct** URL
  for both the app and migrations. That is fine at this scale: one machine with a pool of at most
  10 connections, well under a direct endpoint's limit. If you later want the pooled endpoint for
  the app, set two secrets: `DATABASE_URL` to the pooled string and `MIGRATE_DATABASE_URL` to the
  direct one. The release command and the server's own migration step use
  `MIGRATE_DATABASE_URL` when it is set. The app's queries work through a transaction-mode pooler
  (its locks are transaction-level); this was not run against Neon's pooler.
- **Suspend.** Neon suspends an idle database and drops its connections. The app's pool closes
  idle connections after 10 seconds, so by the time Neon suspends there are none; a dropped
  connection is logged as a warning and replaced, never a crash; a new connection waits up to 15
  seconds for the database to wake. The health check does not touch the database, so it does not
  keep Neon awake.

## Storage

Neon's free plan has a hard storage cap (check the current figure). What bounds the demo:

- A demo store lives **24 hours** from creation and is then deleted with everything in it:
  customers, orders, sessions, runs and run events. `run_events` is append-only (a trigger refuses
  updates and deletes); the purge sets a transaction-local flag the trigger accepts, so the rows go
  with their store and nothing else can delete them.
- Expired stores are purged when the server starts, every hour while it runs
  (`PURGE_INTERVAL_MINUTES`), and whenever a visitor starts a new store. Because the machine stops
  when idle, an expired store can sit until the next visit wakes the machine; it is purged then.
- One seeded store takes about 325 KB (measured locally on 20 stores). `MAX_LIVE_DEMO_STORES=300`
  bounds live stores near 100 MB; past that, new visitors are told the demo is full.
- One address can create 5 stores an hour (`DEMO_STORES_PER_IP_PER_HOUR`).

## Limits in rehearsal mode

- Each session can start 30 runs an hour (`RUNS_PER_HOUR`), counted in the database.
- The daily spend cap (`DESKHAND_DAILY_SPEND_CAP_MICROS`) is **not set** for the demo. The fake
  provider records a pretend cost per run; a cap would count those and could lock visitors out
  over money nobody spent. Set it before ever switching to a real provider.
- A visitor cannot choose the provider or supply a key: the run request takes a message and a
  conversation id, nothing else, and the provider comes from the server's environment.
- Every store route takes the store from the session cookie (D13); an id from another store is
  a 404. The tests for this are in `apps/api/test/session.test.ts`, `support.test.ts` and
  `mcp.test.ts`.
- What the scripted replies cover: the Draft a reply button, every suggested prompt in the
  assistant panel at both agent levels, and any request with an order number (a lookup, or a
  refund proposal with the word "refund"). Drafts and answers state what the lookups returned.
  Anything else gets a one-line pointer to those. Every closing reply says it is rehearsal mode.
- Visitors land on Support with a "Try it" checklist of five steps (draft, send, a refused
  refund, an approved refund, the run trace). It is shown for demo stores only, ticks from what
  the store records, and every step works on the scripted replies.
- The landing page always shows the tour player under "Start a demo store", captioned "The tour
  (1:45, no sound)"; there is no button to open or close it. It plays `apps/web/public/tour.webm`
  in place (VP9 WebM, about 2.4 MB, silent with captions, recorded in rehearsal mode). Only the
  42 KB still is fetched, and only once the player is near the screen; the video is fetched when a
  visitor presses play. The
  file ships in the image through the web build and is served by the app at `/tour.webm`, with
  byte ranges (Safari needs them to play, every browser to seek) and an hour's cache. To replace
  the video, replace that file and redeploy. To point elsewhere, change `TOUR_VIDEO_ADDRESS` in
  `apps/web/src/lib/config.ts` or build with `VITE_TOUR_VIDEO_URL`: a path on the same origin is
  played in place, an https address becomes a link that opens in a new tab (the page's content
  security policy allows media from its own origin only), and empty shows nothing.
- A visitor who already has a store can see the landing page again at `/about` (the brand mark in
  the rail and "About this demo" in the strip under the page go there). Its button reads "Back to
  your demo store" and creates nothing. "Watch the tour" in that strip and in the checklist plays
  the same video in a dialog over the app. Nothing is shown under the video, there or on the
  landing page: no note and no link to the file. Before play the player shows a still from the video
  (`apps/web/public/tour-poster.webp`, 42 KB); if the video is re-recorded, replace the still too.
  A browser that had a store and has none now (it expired) is told so on the landing page; that
  is one flag in the browser's local storage.
- If the machine stops while a run is waiting for an approval, that run ends as "interrupted" on
  the next start, and its approval card reads "Expired". Fly counts an open connection (the run's event stream) as activity, so this
  should need a closed tab; it was not observed on Fly.

## Resetting the demo

- One visitor's store: "Reset store" in the store strip.
- Everything: every store expires within 24 hours on its own. To clear it now, empty the
  database in the Neon console (reset the branch, or drop and recreate the database) and run
  `fly deploy --ha=false` again so the release command recreates the schema. There is no admin
  command for this in the app.

## Cost

Figures as published in early December 2026; prices change, so check
[Fly's pricing](https://fly.io/docs/about/pricing/) and [Neon's pricing](https://neon.com/pricing)
before relying on them.

- **Neon:** the free plan. It includes 1 GB of storage per project and 100 compute-hours a month,
  and the database suspends after five idle minutes, so it only runs while someone is using the
  demo. At the storage cap, writes fail until space is freed (`MAX_LIVE_DEMO_STORES` keeps this
  deployment near 100 MB).
- **Fly:** the smallest machine (`shared-cpu-1x`, 256 MB) is listed at about $2.19 a month
  running all the time; this deployment uses 512 MB, which costs more than that if it never
  stops. With auto-stop it is billed for the seconds it runs plus a small charge for the stopped
  machine's disk. Fly gives personal organizations $5 of usage a month once a card is on file,
  which should cover a demo opened a few times a day. Outbound data for a demo is negligible.

## Tearing it down

```sh
fly apps destroy <app>
```

Then delete the Neon project in its console. Remove the "Live demo" line from the README.

## Switching to a real model later

Not part of this deployment. It would mean setting `DESKHAND_PROVIDER`, a model and a key as
secrets, setting `DESKHAND_DAILY_SPEND_CAP_MICROS`, and setting a spend limit on the provider's
dashboard. Decide that separately: a public link with a real model spends money on every visit.

## What was checked

Checked locally, on a throwaway database:

- `docker build` succeeds; the container starts as the `node` user with a read-only root
  filesystem, 512 MB and one CPU, and answers the health check about 2 seconds after start.
- The image's release command migrated an empty database.
- In a browser at the container's port: landing page, new demo store, Support inbox, draft a
  reply, edit it, approve it, reload on a deep link. No console errors under the content security
  policy.
- With the app's database connections terminated mid-session, the next request succeeded and the
  server logged the dropped connections without stopping.

Not checked, because nothing was deployed:

- `fly.toml` against Fly itself (`fly config validate` needs a login).
- A real connection to Neon: TLS, wake from suspend, and the pooled endpoint.
- Cold-start time on Fly, and Fly's proxy headers (`Fly-Client-IP`, `X-Forwarded-Proto`) as the
  server sees them.
