# Salary Reality Index — Vercel + Neon

Static frontend (`public/`, original frontend exact plus the update
feature) + one Vercel Function (`api/index.mjs`, reached via the
`/api/(.*)` rewrite in `vercel.json` — a plain `api/[...path]`
catch-all only matches a single segment on Vercel, so multi-segment
routes like `/api/admin/reports` would 404 at the edge) + Neon
Postgres. `/health` rewrites to `/api/health`, `/admin` to
`admin.html`, `/favicon.ico` to `favicon.svg`. Region `sin1`,
function `maxDuration` 60.

Staging package only until deployed and verified live; the original
Netlify package (`~/workspace/salary-reality-index-netlify/`) is
untouched and keeps running until Hashir decides cutover.

## Rules baked in (never regress)

- **Small-n suppression:** no public statistic (median, p25, p75,
  median total, company median) below **5 approved reports**; exact
  count withheld below the floor; min/max never published. Company
  named only at ≥5.
- **Fail-closed admin:** if `ADMIN_CODE` is unset or under 16
  characters, every admin endpoint returns 503 and the public site
  keeps working. There is no default code anywhere. The site can
  deploy safely before the code is set; moderation simply stays
  disabled until Hashir sets it.
- **DB-backed throttling** (survives serverless instances): report
  submit 5/hour per IP-hash; admin-code failures 10/15 min per
  IP-hash, 100/15 min global. Only a salted HMAC hash of the IP is
  stored, pruned after 24h. Timing-safe code comparison.
- EXAMPLE seed reports are excluded from all stats; reference
  figures are sourced and never mixed into community medians.

## Environment variables (names only — values set in Vercel, never in code/chat)

| Name | Who sets it | Notes |
|---|---|---|
| `DATABASE_URL` | Vercel/Neon integration | Pooled Neon URL. `POSTGRES_URL` / `POSTGRES_PRISMA_URL` / `NEON_DATABASE_URL` are also accepted. |
| `ADMIN_CODE` | **Hashir only**, in Vercel project settings | ≥16 chars, long + random. Until set, admin = 503 (fail-closed). |
| `THROTTLE_SALT` | Optional | Extra salt for IP hashing. If unset, derived from `ADMIN_CODE`. |

Check state without secrets: `GET /health` →
`{"ok":true,...,"admin_configured":true/false}`.

## Database

Schema + seed are ensured automatically on first DB use per cold
start (idempotent DDL in `lib/schema-sql.mjs`, generated from
`db/migrations/` by `scripts/gen-schema-sql.mjs`, advisory-locked,
seed-once `_schema_seed` marker, sentinel table `reference_figures`).
No manual migration step; `scripts/migrate.mjs` remains a manual
repair path. Seed = 13 published reference figures + 3 EXAMPLE
reports. Zero real community reports are seeded. No uploads/blob
store: this app has no file uploads. **Never edit/rename an applied
migration** — add a new one with a later timestamp prefix and
regenerate `lib/schema-sql.mjs`.

## Local test (no Vercel/Neon account needed)

```
npm install
npm test        # handler flows (in-memory store) + real migration/store on pg-mem
npm run build   # file/syntax/secret/Netlify-dep verification (also the Vercel build command)
```

## Deploy steps (only on Hashir's word — not done by this package)

1. Create the GitHub repo from this folder and push `main`
   (bump version first, see Updates below).
2. Vercel → Add New Project → import the repo. Framework preset:
   Other. Build command `npm run build` (default from package.json),
   output directory `public` if asked; `vercel.json` carries
   rewrites/headers/region/function settings.
3. Storage → create/connect a Neon Postgres database to the project
   so `DATABASE_URL` (pooled) is injected. A fresh empty database is
   fine — schema + honest seed auto-apply on first DB use.
4. Hashir sets `ADMIN_CODE` himself in Vercel project settings
   (value never in chat/code), optionally `THROTTLE_SALT`. Safe to
   deploy before this — admin stays 503.
5. Deploy, then verify on the live URL:
   `/` homepage loads; `/health` ok + `admin_configured`;
   `/api/meta` lists + `min_reports_for_stats: 5`; `/api/stats`
   suppressed/empty with no exact salary; `/api/reference` shows the
   13 sourced figures; `/admin` loads, wrong code = 403 (or 503 if
   `ADMIN_CODE` unset); version chip bottom-right shows v1.1.0.
6. Original Netlify site keeps running until Hashir decides cutover
   after live verification. Note: reports submitted on the old site
   do not move automatically — data migration is a separate,
   owner-approved step if real reports exist there.

## Updates

This app checks for updates automatically: `public/update.js`
compares its `APP_VERSION` against `public/version.json` on load and
every 30 minutes, and shows an "Update now" banner when a newer
version is live. A small version chip in the bottom-right corner
also lets users check manually.

On every push, bump the version in all three places so they stay in
sync (the build fails if they drift):

1. `public/version.json` — `version` (and `buildDate` / `notes`)
2. `public/update.js` — `APP_VERSION`
3. `package.json` — `version`

Pushing to GitHub (`main`) auto-deploys on Vercel; once the deploy
is live, users on the old version get the update banner and can
update in one tap.

## Rollback

- Code: Vercel dashboard → Deployments → previous deployment →
  Promote/Rollback.
- Data: migrations are forward-only. A bad data change needs a new
  corrective migration.
- Admin lockout: throttling clears itself after 15 minutes.

## Unproven until first deploy

Real Neon provisioning, function routing on Vercel, and cold-start
auto-migrate against a real Neon database are only proven by the
first deploy above. Local tests prove handler logic, SQL, migration
and seed.
