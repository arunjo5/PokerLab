# PokerLab — Backend

PokerLab’s Next.js API handles accounts, saved hands, ranges, solves, player profiles, training progress, bankroll entries, and billing. The [frontend](../frontend/README.md) runs the poker engines and screens imported files in the browser.

## Stack

- Next.js 14 (App Router) + TypeScript
- Auth.js (NextAuth v5): username/password (bcrypt) + optional Google, JWT sessions
- Prisma + PostgreSQL (Neon)
- Upstash Redis for rate limiting (in-memory fallback when unset)
- Stripe Checkout, Customer Portal, and webhooks for the Pro plan (optional)

## Setup

```bash
npm ci
```

Create `.env` in `backend/` and point `DATABASE_URL` at your development database.

```env
DATABASE_URL="postgresql://user:password@localhost:5432/pokerlab"
AUTH_SECRET="generate with: openssl rand -base64 32"
AUTH_URL="http://localhost:3000"

# Google sign-in (optional — omit both to run username/password only)
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""

# Rate limiting (optional — falls back to an in-memory limiter when unset,
# which only limits one instance, so set both in production)
UPSTASH_REDIS_REST_URL=""
UPSTASH_REDIS_REST_TOKEN=""

# Optional hard limit on unique observed hands per account.
# Leave empty for unlimited observation history.
POKERLAB_MAX_OBSERVATIONS=""

# Stripe Checkout needs the secret key and both price IDs.
# Subscription updates also require the webhook signing secret.
STRIPE_SECRET_KEY=""
STRIPE_WEBHOOK_SECRET=""
STRIPE_PRICE_MONTHLY=""
STRIPE_PRICE_YEARLY=""
APP_URL="http://localhost:5173"   # where Stripe sends users back
```

Apply the schema and start the API.

```bash
npx prisma db push        # create the schema
npm run dev               # http://localhost:3000
```

See [setup.md](./setup.md) for the full auth/DB walkthrough (Google OAuth, Neon, production).

### Upgrading an existing database

Before deploying the API, confirm that `DATABASE_URL` targets the intended project, database and branch. Run these commands from `backend/`.

```bash
npx prisma validate
npx prisma db push
npx prisma generate
```

Phase 5 adds played dates, private player directories, compact observations and training summaries. For a Phase 4 database you can instead apply [phase5.sql](prisma/phase5.sql) once with `psql -X -v ON_ERROR_STOP=1 -f prisma/phase5.sql` using the target database’s PG environment variables and regenerate the client. Old imports with no reliable play date stay undated until reimported. If Prisma reports a destructive change, stop and check for unrelated schema drift. The build regenerates the client but does not update the database.

## Scripts

- `npm run dev` / `npm run build` / `npm run start`
- `npm run lint` — next lint
- `npm run test` — Vitest
- `npm run test:postgres` — integration tests with `POKERLAB_TEST_DATABASE_URL` pointing to a local `pokerlab_phase5_test` database with the current schema
- `npm run storage:report` — read-only database and table sizes, estimated row counts and average table bytes per account. The average includes indexes and fixed overhead. This measures a single database. Project-wide billing may include other storage.

## Structure

```
src/
├── auth.ts                       Auth.js config (Credentials + Google, JWT)
├── app/
│   ├── api/health/               liveness check for the daily cron
│   ├── api/auth/[...nextauth]/   NextAuth handlers
│   ├── api/auth/signup/          username/password signup
│   ├── api/recovery/             one-time password recovery codes
│   ├── api/searches/             saved-hand list + create (LRU-capped)
│   ├── api/searches/[id]/        favorite, rename, touch, or delete one
│   ├── api/searches/import/      bulk hand-history import, deduped by the site's hand id
│   ├── api/export/               paginated export of saved hands
│   ├── api/billing/              status, Stripe Checkout + Customer Portal sessions
│   ├── api/webhooks/stripe/      signed webhook that mirrors subscriptions onto users
│   ├── api/share/                Pro short links: create + list, resolve/rename/delete one
│   ├── api/ranges/               saved ranges (per-plan cap)
│   ├── api/solves/               saved solver spots (per-plan cap)
│   ├── api/players/              personal identity links and tracking choices
│   ├── api/observations/         deduplicated table observations
│   ├── api/stats/                session review, hand stats and Pro backfill
│   ├── api/bankroll/             account ledger summaries
│   ├── api/training/             exercise reservations, results and mistake bank
│   ├── layout.tsx · page.tsx · providers.tsx · theme.ts
│   └── globals.css
├── components/                   Header, auth (SignInButton, UserMenu), ColorModeToggle
├── contexts/AuthContext.tsx
├── lib/
│   ├── prisma.ts                 Prisma client
│   ├── rateLimit.ts              Upstash + in-memory limiter
│   ├── body.ts                   JSON body parsing + input sanitizing
│   ├── plan.ts                   plan limits + effective plan lookup
│   ├── stripe.ts                 Stripe client, price ids, return URL
│   ├── billing.ts                subscription → user sync used by the webhook
│   ├── shareLinks.ts             short-link codes, payload validation
│   ├── library.ts                range-key and solver-spot validation for saved items
│   ├── bankroll.ts               ledger validation and update rules
│   ├── training.ts               training request validation and pagination
│   ├── credentialVersion.ts      session invalidation on password reset
│   ├── gate.ts                   cross-site, session, and rate-limit checks
│   └── stats.ts                  Pro gate + per-hand stats validation
└── types/next-auth.d.ts
```

## Data model

Prisma models in `prisma/schema.prisma`:

- `User` — account, plan, and Stripe customer/subscription fields
- `Account` · `Session` · `VerificationToken` — Auth.js tables
- `Search` — saved calculator scenarios and replays. The unique `(userId, handId)` pair prevents duplicate imports. The default limits are 500 hands on Free and 5,000 on Pro.
- `PlayerDirectory` · `Observation` — private profile links and compact counters per deal. Reimporting a hand can fill a missing date without counting the same deal twice.
- `TrainingMonth` — older Free reports grouped by month and exercise type
- `ShareLink` — Pro short links keyed by a public `code`
- `SavedRange` · `SavedSolve` — the per-account library, each capped by plan
- `LedgerEntry` — a ledger summary identified by account and opaque key. A saved session ID can link to one ledger per account. Deleting the account removes its ledgers. The ledger and replay library have independent lifetimes.
- `TrainingSession` — exercise reservations and completed score summaries, keyed by account and run ID
- `TrainingMistake` — due dates and exercise references, keyed by account and exercise. Deleting a saved hand removes its linked exercises. Account deletion removes all training and profile data.

## API

- `GET /api/health` — the daily cron checks the database and exercises the rate limiter, which can fall back to memory
- `POST /api/auth/signup` — create a username/password account
- `POST /api/recovery` — issue or redeem a one-time code for a username/password account
- `GET /api/searches` — list saved hands by play date, undated saves last, in pages (`?limit=60&cursor=<id>`, `?starred=1`); rows are previews, so range key lists and replay action logs are omitted
- `GET /api/searches/[id]` — the full saved hand
- `DELETE /api/searches` — delete every non-favorite
- `POST /api/searches` — save a hand (prunes least-recently-used non-favorites past the per-user cap)
- `POST /api/searches/import` — optional session saves use `{ items, preserveExisting: true }` with up to 100 distinct hand IDs per request (1 MiB maximum). Each transaction returns `stored` entries with the saved ID, source ID and duplicate status. If new hands would exceed storage, the batch returns 409 without removing earlier hands. Legacy requests without this option retain the 25-item limit and LRU pruning.
- `PATCH /api/searches/[id]` — toggle favorite, rename, or touch (mark recently used)
- `DELETE /api/searches/[id]` — delete a hand
- `GET /api/export` — signed-in hand export. Pass the returned `nextCursor` as `cursor` until it is null. Each page contains up to 100 hands and targets a 3.5 MB response budget.
- `GET /api/billing/status` — current plan, save cap, and usage
- `POST /api/billing/checkout` — start a Stripe Checkout session (`{ interval: "month" | "year" }`)
- `POST /api/billing/portal` — open the Stripe Customer Portal
- `POST /api/webhooks/stripe` — Stripe webhook (signature-verified)
- `GET /api/share` — list your short links
- `POST /api/share` — create a short link (Pro; `{ kind: "scenario" | "replay", payload, name? }`)
- `GET /api/share/[code]` — resolve a short link (public)
- `PATCH /api/share/[code]` — rename · `DELETE /api/share/[code]` — delete
- `GET /api/ranges` · `POST /api/ranges` — list / save a range (`{ name, keys }`)
- `PATCH /api/ranges/[id]` · `DELETE /api/ranges/[id]` — rename or replace keys / delete
- `GET /api/solves` · `POST /api/solves` — list / save a solver spot (`{ name, config, summary }`)
- `PATCH /api/solves/[id]` · `DELETE /api/solves/[id]` — rename / delete
- `GET /api/players` · `POST /api/players` — read profiles or use `identify`, `link`, `rename`, `merge`, `unlink` or `track`. Free can track three opponents.
- `GET /api/observations` · `POST /api/observations` — fetch up to 500 deals per page (optional `sessionId` and `cursor`) or record up to 250 observations per request. No hole cards or action logs are stored here. `POKERLAB_MAX_OBSERVATIONS` optionally sets a positive integer limit per account. A batch exceeding that limit after deduplication returns `409 observation_limit`. Existing observations and prior successful batches survive. Repeated batches are safe to retry. This does not limit browser screening or the hand library.
- `GET /api/stats/hands` — basic saved hand stats on Free and full results on Pro, up to 100 per page. Missing or outdated stats include a full replay for recalculation.
- `POST /api/stats/backfill` — store client-computed stats on older imported hands (Pro)
- `GET /api/stats/review?sessions=1` — list saved imports, most recently played first. Use `/api/stats/review` to page through saved replays or add `?session=<id>` for one session. The browser screens the hands and shows up to five key hands on Free or all on Pro.
- `PATCH /api/stats/review` — set or clear a player's flag using `{ id, hero, flagged }`. Updates only that seat in the owned replay's `reviewFlags` JSON. No schema migration is required.
- `GET /api/training` · `POST /api/training` — signed-in training progress and practice sessions.

### Bankroll

All `/api/bankroll` requests use the signed-in account. Send same-origin JSON for writes. The browser parses exports, matches player IDs and computes session scores locally. The API stores only explicitly saved summaries, independently of the hand storage limit.

- `GET /api/bankroll` returns `{ plan, records, nextCursor }` in key order. Pass `?cursor=` for the next page of up to 24 entries. Use either `?key=` or `?session=` alone for a single entry.
- `POST /api/bankroll` takes `{ record, version }` up to 128 KiB. Use `null` for a new entry or its last `updatedAt` value to replace it.
- `DELETE /api/bankroll` takes `{ key, version }` using the same `updatedAt` value. This leaves saved hands intact.

Each record includes `key`, optional link `sessionId` (null if unlinked), `label`, `hero`, `unit`, `start`, `end`, `minutes`, `buyIn`, `buyOut`, `stack`, `net` and `opponents`. Use UTC ISO timestamps and null for unknown timing fields. Store money in integer hundredths and chips in whole units. Net must equal buy-out plus remaining stack minus buy-in. Pro can save up to 500 opponent names and net results. Free submits and receives an empty opponent list. Raw ledgers and PokerNow player IDs stay out of the record.

The API returns `403` for Free writes with opponent data and `409` for duplicate keys, conflicting session links, stale versions or attempts to replace a completed result with an older snapshot. Reload the existing entry before retrying.

### Training

`GET /api/training` returns `{ plan, remaining, history, bank, nextCursor }`. History lists completed runs newest first. The bank lists the earliest due exercises first. Free shows the five latest reports and up to 25 bank entries. Older Free results are summarized by month and mode. Pro has no daily limit (`remaining: null`). On Pro, append both arrays from each response and pass `nextCursor` as `?cursor=` until it is null. A page holds up to 50 summaries and 500 bank entries.

Send same-origin JSON to `POST /api/training` (256 KiB maximum). Successful responses include `{ plan, remaining }`.

- `{ op: "start", id, mode, count, custom }` reserves 1–100 exercises. Generate a unique ID per run and reuse it for retries. Free includes 20 exercises per UTC day across preflop, equity, odds, river previews (one per run) and mistake practice. Personal practice has a separate five-hand limit per Free run. Sizing, ranges, exploit, texture and custom settings require Pro. A reservation counts at start, even if the player stops early.
- `{ op: "finish", id, summary, changes }` completes the reserved run once. The summary includes counts, time, EV loss and breakdowns by street and position. Each `{ key, item }` schedules a mistake or removes it when `item` is null. The summary and bank changes commit together. A retry cannot recreate a previously removed item. The bank keeps generation settings and a seed or a reference to an owned saved replay. Temporary hands, cards and action logs stay out of training storage.
- `{ op: "remove", key }` deletes one bank entry for the signed-in account.

Daily practice uses `mode: "daily"` and shares the daily exercise allowance. Pro mixes reserve with `custom: true`. Free mixes support the basic modes and at most one river preview per set. The server validates the exercise breakdown on completion, including answers that never enter the mistake bank.

New summaries include `byMode` and `byDecision` score groups plus `reviews` counts for recurring and resolved mistakes. The API accepts older summaries for existing modes. The additional fields use the existing JSON column, so no new migration is needed on installations with training enabled. Deploy the API before the client that sends the new fields.

The API returns `403 pro_required` for restricted options, `409 daily_limit` when a reservation exceeds the remaining budget, and `409 session_conflict` when a run ID is reused with different settings. Reads and updates share the account's read and save rate limits.

### Password recovery

While signed in, send same-origin JSON `{ action: "issue", password }` to
`/api/recovery`. After checking the current password, the response returns
`{ code }` once. Keep this code in a password manager. Generating a new code
replaces the previous one. Codes expire after 365 days. Google accounts use
Google's recovery process.

After signing out, send `{ action: "reset", username, code, password }` to the
same endpoint. Use the new password here, with at least eight characters and
at most 72 UTF-8 bytes. A successful reset returns `{ ok: true }` and consumes
the code. Sign in again and generate a fresh recovery code for future use.
An account without a previously generated code cannot use this flow.

The existing `VerificationToken` table holds a SHA-256 digest of the random
code. Resetting the password and consuming the code take place in one database
transaction. A separate marker records a version derived from the new bcrypt
salt. Credential sessions check that version on the next authenticated request.
Old sessions without a version remain valid until the account's first reset.
There is no database migration or email service to configure.

## License

MIT
