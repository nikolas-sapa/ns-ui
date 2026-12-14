# Deployment

The site deploys to **Cloudflare Workers** via OpenNext
(`@opennextjs/cloudflare`; config in `open-next.config.ts` + `wrangler.jsonc`),
worker name `ns-ui-registry`, with `design.helpmarq.com` attached as a
Cloudflare-managed custom domain. It does **not** deploy to Vercel anymore:
the Vercel account is over Hobby usage limits with serving disabled, and
`vercel.json` / `.vercelignore` are still in the repo but drive nothing.

**The Convex backend does NOT deploy with the frontend.** This changed with
the migration — see below. There is no separate preview environment; the
workers.dev URL serves whatever version was last deployed.

## Deploying

**Pushing to `main` deploys nothing.** There is no CI/CD. Production deploys
are manual:

```bash
npm ci
npm run cf:deploy    # opennextjs-cloudflare build + deploy -- --keep-vars
```

Requires: a wrangler login with Workers write on the account
(`npx wrangler login`), and `.env.local` present with at least
`NEXT_PUBLIC_CONVEX_URL` — `NEXT_PUBLIC_*` values are compiled into the bundle
at build time.

- `--keep-vars` is load-bearing. Without it wrangler resets the Worker's
  variables to what `wrangler.jsonc` declares — which is nothing — and wipes
  every secret. Never drop it.
- If the change touches anything under `convex/`, deploy Convex **first**:
  `npx convex deploy`, then `npm run cf:deploy`. Neither `cf:deploy` nor
  `npm run build` touches Convex. `npx convex dev --once` is codegen against
  the DEV deployment, not a production deploy.
- After deploying, verify live before claiming done: `/api/health` must
  return `{"ok":true}`, `/registry.json` and `/v1/r/<name>.json` must be 200,
  plus at least one Worker-invoked HTML route. Then
  `npm run test:convex-deployed` probes every `api.<module>.<fn>` the app
  calls against the deployment and fails naming the missing one — with no
  structural mechanism coupling the two deploys anymore, that probe plus the
  ordering above are the whole defense against the drift outages this repo
  has already had three times (see AGENTS.md).

## What the build does

`npm run build` is `npm run registry:build && next build`, and the OpenNext
build invokes it, so the full generation chain runs on every deploy — see
[Architecture](Architecture). The chain ends with
`scripts/build-static-api-aliases.ts`, which materializes the registry JSON
(`registry.json`, `v1/registry.json`, `v1/r/*.json`, `v1/llms.txt`,
`nav-tree.json`) into `public/` so those high-traffic reads serve as free
static assets instead of Worker invocations. Workers Free is 100k
invocations/day while static assets are unlimited — do not remove the alias
step or route those reads back through the Worker.

`lib/status.generated.json` is consumed by a static `import` in
`app/status/page.tsx`, never an fs read at runtime, because it is generated
in the same chain.

## `/status`

`app/status/page.tsx` renders two layers.

**Live reads, taken for that render.** `lib/status-checks.ts` fetches the
production origin's component count, the published CLI and MCP versions from
npm, and probes Convex. The banner states the worst state among those reads
and nothing else.

**Ninety days of recorded daily bars.** Drawn purely from snapshots recorded
in Convex. Nothing is seeded and nothing is backfilled: a day with no row
renders as an inert grey "no data" bar, which is the correct render for every
day before recording began. An uptime figure only appears once there is at
least one recorded day to compute it from, with its denominator printed next
to it.

`lib/status.generated.json` supplies the build-time measurements (component
counts, payload/screenshot/meta/poster/preview coverage, redirect pairs, the
versions the deploy was built against). It is measured by
`scripts/build-status.ts`, which runs last in the chain because it measures
the other scripts' output.

## The snapshot poller

One caller writes samples, via `POST /api/status-snapshot`:

| Caller | Schedule | Role |
|---|---|---|
| `.github/workflows/status-poll.yml` | `*/10 * * * *` | The only sampler. |

There is no fallback. The once-a-day `vercel.json` cron died with the
migration — the OpenNext worker is fetch-only — so a day GitHub skips
entirely is a blank day. The workflow was verified working against the
Cloudflare deployment on 2026-12-14.

**The 10-minute figure is a request, not a guarantee, and the repo is emphatic
about this.** GitHub's documented minimum interval for `schedule` is 5
minutes, scheduled workflows run on shared infrastructure and are commonly
delayed at peak, a run can be dropped rather than queued, and GitHub disables
schedules on repositories with no activity for 60 days. The real gap between
two samples is unbounded. The comment blocks in both the workflow and the
route state that no copy anywhere may describe this as continuous monitoring,
a heartbeat, or a 10-minute guarantee. The only truthful record of how much
was measured on a given day is that row's `sampleCount`.

Each call takes one measurement per service and adds it to that UTC day's row;
the row stays one bar per `(day, service)` however often it runs, so calling
it again by hand is safe. The workflow deliberately does not use `curl
--retry`: a retry after a response it never saw would count one measurement
twice.

A check that cannot determine its state writes **nothing** — the day stays
absent for that service. Every fetch in the route is `cache: "no-store"`
rather than the shared helpers in `lib/status-checks.ts`, which pass
`next: { revalidate: 3600 }`; reusing those in a scheduled job could stamp an
hour-old value with this moment's timestamp.

## Environment variables

Names only. Values are never written in the repo, in CI config, or here.
`.env.example` is the committed template and documents each one; copy it to
`.env` locally.

Runtime secrets live in the Cloudflare Worker secrets of `ns-ui-registry`,
managed with `npx wrangler secret put <NAME>` / `npx wrangler secret list`.
A secret applies to new invocations immediately, no redeploy needed — except
`NEXT_PUBLIC_*`, which is compiled into the bundle at build time and requires
a rebuild. The Convex copies are set with `npx convex env set`.

| Variable | Where it must be set |
|---|---|
| `NEXT_PUBLIC_REGISTRY_ORIGIN` | Optional. Overrides the `design.helpmarq.com` default in `lib/registry-origin.ts`. |
| `NEXT_PUBLIC_CONVEX_URL` | Next runtime, at build time. Required by the account surfaces (`/submit`, `/account`, `/welcome`, `/u/<handle>`, the routes under `app/api/...`). No default; unset, those surfaces crash in the browser. The component pages do not read it. |
| `EMAILOCTOPUS_API_KEY`, `EMAILOCTOPUS_LIST_ID` | Worker secrets, server-only. The email capture form degrades to an error state if either is unset. |
| `OWNER_EMAILS` | Convex deployment. Fails closed when empty. |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | **Two places.** The same GitHub OAuth App credentials are needed as Worker secrets (for `/submit`'s handshake) and on the Convex deployment (for sign-in). A missing copy on the Next side breaks only the submission portal, not sign-in. |
| `SUBMIT_TOKEN_BINDING_SECRET` | Worker secret. Required — `/api/submit/github/callback` and `/api/submit` both fail closed without it. |
| `GITHUB_REPO_OWNER`, `GITHUB_REPO_NAME`, `GITHUB_DEFAULT_BRANCH` | Optional. Default to this repo from `package.json`; only needed for a fork or staging deployment. |
| `CRON_SECRET` | **Two places with the same value:** the Cloudflare Worker secrets, and as a GitHub repository secret for the poll workflow. The workflow sends it as `Authorization: Bearer <CRON_SECRET>`; the route rejects a mismatch. |
| `STATUS_SNAPSHOT_SECRET` | **Two places with the same value:** the Worker secrets and the Convex deployment. |

The two status secrets are not redundant. `CRON_SECRET` gates the route.
`STATUS_SNAPSHOT_SECRET` gates the Convex `status.record` mutation itself,
which is a public internet-facing endpoint (`NEXT_PUBLIC_CONVEX_URL` is in the
client bundle) that the route's guard does not stand in front of. Without the
second check anyone holding the deployment URL could forge uptime history.
Both fail closed: an unset or empty secret means nobody can write.

`status.record` derives the day from the server clock rather than trusting the
caller, so even a leaked secret cannot rewrite the past.

The poll workflow also reads an optional repository **variable**,
`STATUS_SNAPSHOT_URL`, to point at a different deployment; it defaults to
production.
