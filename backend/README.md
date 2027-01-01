# PokerLab — Backend

PokerLab’s Next.js API handles accounts, session reports, saved hands, ranges, solves, player profiles, training progress, bankroll entries, and billing. The [frontend](../frontend/README.md) runs the poker engines and screens imported files in the browser.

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
AUTH_URL="http://localhost:5173"   # the address people open; Google returns there
APP_URL="http://localhost:5173"    # the same address, also needed without Stripe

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
```

Apply the schema and start the API.

```bash
npx prisma db push        # create the schema
npm run dev               # http://localhost:3000
```

Password recovery and the data resets accept a request without a `Sec-Fetch-Site` header (Safari before 16.4) only when its `Origin` is `APP_URL`. Stripe sends users back there too.

See [setup.md](./setup.md) for the full auth/DB walkthrough (Google OAuth, Neon, production).

### Upgrading an existing database

Before deploying the API, confirm that `DATABASE_URL` targets the intended project, database and branch. Run these commands from `backend/`.

```bash
npx prisma validate
npx prisma db push
npx prisma generate
```

For a SQL upgrade from Phase 5, apply [phase6.sql](prisma/phase6.sql) once **instead of** `db push`. Set PostgreSQL’s connection environment variables for the intended database, then run `psql -X -v ON_ERROR_STOP=1 -f prisma/phase6.sql` and `npx prisma generate`. From Phase 4, apply [phase5.sql](prisma/phase5.sql) first. The build generates a client but does not migrate the database.

Phase 6 adds separate report and upload tables, shared observation memberships and a nullable training reference when a replay is removed. Existing replays and ledgers remain intact. Reimport the original log to add a full report for older sessions. Unknown playing dates remain undated. Check any destructive schema drift before continuing.

Earlier releases saved decimal PokerNow log amounts at one hundredth of their size. The API now refuses such amounts. After deploying both apps, run `node scripts/repair-cents.mjs` to count the stored hands and add `--write` to repair them. Hands counted as `unclear` could be old or correct, so they stay as they are.

If `SELECT count(*) FROM "Search" WHERE "isReplay" AND "handId" IS NULL AND name LIKE 'PokerNow #%' AND NOT replay ? 'session'` finds hands of the first importer, run [early-imports.sql](prisma/early-imports.sql) once. It lists them as a session, so that all analytics pages and the Library know them.

## Scripts

- `npm run dev` / `npm run build` / `npm run start`
- `npm run lint` — ESLint
- `npm run test` — Vitest
- `npm run test:postgres` — integration tests with `POKERLAB_TEST_DATABASE_URL` pointing to a local `pokerlab_phase5_test` database with the current schema. Includes isolated account, import, archive, deletion and retry checks.
- `npm run test:postgres -- integration/storage.postgres.mjs` — repeat the synthetic heads-up benchmark for 237 and 10,000 hands. Temporary tables include the real indexes and TOAST storage. The output separates report bytes, optional replay bytes and the combined total. Player observations and ledger records are measured separately by `storage:report`.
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
│   ├── api/account/data/         unlink an own ID, reset the player identity or all poker data
│   ├── api/searches/             saved-hand list + create (LRU-capped)
│   ├── api/searches/[id]/        favorite, rename, touch, or delete one
│   ├── api/searches/import/      bulk hand-history import, deduped by the site's hand id
│   ├── api/sessions/             personal reports and session management
│   ├── api/export/               paginated export of saved hands and reports
│   ├── api/billing/              status, Stripe Checkout + Customer Portal sessions
│   ├── api/webhooks/stripe/      signed webhook that mirrors subscriptions onto users
│   ├── api/share/                Pro short links: create + list, resolve/rename/delete one
│   ├── api/ranges/               saved ranges (per-plan cap)
│   ├── api/solves/               saved solver spots (per-plan cap)
│   ├── api/players/              personal identity links and tracking choices
│   ├── api/observations/         deduplicated table observations
│   ├── api/stats/                session review, hand stats and backfill
│   ├── api/bankroll/             account ledger summaries
│   ├── api/training/             exercise reservations, results and mistake bank
│   ├── layout.tsx · page.tsx · providers.tsx · theme.ts
│   └── globals.css
├── components/                   Header, auth (SignInButton, UserMenu), ColorModeToggle
├── contexts/AuthContext.tsx
├── lib/
│   ├── prisma.ts                 Prisma client
│   ├── retry.ts                  database errors that are worth another try
│   ├── rateLimit.ts              Upstash + in-memory limiter
│   ├── body.ts                   JSON body parsing
│   ├── text.ts                   input sanitizing
│   ├── plan.ts                   plan limits + effective plan lookup
│   ├── stripe.ts                 Stripe client, price ids, return URL
│   ├── billing.ts                subscription → user sync used by the webhook
│   ├── shareLinks.ts             short-link codes, payload validation
│   ├── library.ts                range-key and solver-spot validation for saved items
│   ├── sessionData.ts            session inputs, progress and reconciliation
│   ├── sessionStore.ts           packed measurements and account-scoped writes
│   ├── sessionUpload.ts          multi-part uploads, retries and receipts
│   ├── sessionSql.ts             shared SQL for grouping imports into sessions
│   ├── handStorage.ts            hand checks, list previews, compact replay rows, play dates and current names
│   ├── players.ts                profile, ID and observation rules
│   ├── playerStore.ts            profile and observation writes
│   ├── pokerData.ts              deletes all poker data of an account
│   ├── bankroll.ts               ledger validation and update rules
│   ├── training.ts               training request validation and pagination
│   ├── trainingArchive.ts        monthly totals of older Free reports
│   ├── credentialVersion.ts      session invalidation on password reset
│   ├── gate.ts                   cross-site, session, account, and rate-limit checks
│   ├── stats.ts                  stats version and validator for the routes
│   └── statsValidation.ts        per-hand stats validation
└── types/next-auth.d.ts
```

## Data model

Prisma models in `prisma/schema.prisma`:

- `User` — account, plan, and Stripe customer/subscription fields
- `Account` · `Session` · `VerificationToken` — Auth.js tables
- `Search` — saved calculator scenarios and replays. The unique `(userId, handId)` pair prevents duplicate imports. Free has 500 library slots and Pro has 10,000.
- `ImportSession` · `SessionHand` — progress, playing and import dates, and packed personal measurements per unique deal. Reports use no replay slots. Reports and unfinished uploads together are limited to 100 MB per account, about 135,000 hands.
- `SessionUploadPart` — compressed, private batches for one upload. The final transaction publishes the complete report and replaces those batches with a retry receipt. Abandoned batches and receipts expire after 24 hours and are reclaimed when another upload starts.
- `PlayerDirectory` · `Observation` — private profile links and compact counters per deal. Reimporting a hand can fill a missing date and correct its counters without counting the same deal twice. A deal without a `unit` counts as dollars and leaves a saved unit unchanged.
- `TrainingMonth` — Free reports beyond the latest 1,000, grouped by month and exercise type
- `ShareLink` — Pro short links keyed by a public `code`
- `SavedRange` · `SavedSolve` — the per-account library, each capped by plan
- `LedgerEntry` — a ledger summary identified by account and opaque key. A saved session ID can link to one ledger per account. The ledger and replay library have independent lifetimes.
- `TrainingSession` — exercise reservations and completed score summaries, keyed by account and run ID
- `TrainingMistake` — due dates and exercise references, keyed by account and exercise. Removing a replay marks linked exercises as archived while retaining the mistake history.

The app has no account deletion. When a `User` row is deleted by hand, the database removes everything linked to it except its two kinds of `VerificationToken` rows, `password-recovery:<user id>` in `identifier` and `password-session:<user id>` in `token`. Cancel a Stripe subscription first.

## API

Every signed-in route except `GET /api/billing/status` accepts the user ID of the account on screen in `X-PokerLab-Account` and answers `409` if another account has signed in since. `POST /api/searches` also takes it as `account` in the body, because a beacon has no headers.

- `GET /api/health` — the daily cron checks the database (`503` when it is down) and exercises the rate limiter. `limiter` is `upstash`, or `memory` when Upstash is unset or not answering
- `POST /api/auth/signup` — create a username/password account
- `POST /api/recovery` — issue or redeem a one-time code for a username/password account
- `POST /api/account/data` — same-origin JSON with the user ID in `X-PokerLab-Account`. `{ op: "unlinkSelf", profileId, ref }` forgets one own PokerNow ID, `{ op: "resetIdentity", profileId, confirmation: "RESET IDENTITY" }` all of them. `{ op: "resetData", confirmation: "RESET ALL DATA" }` deletes all poker data and keeps the account, subscription and today’s Free usage
- `GET /api/searches` — list saved hands by play date, or by the time of saving when there is none, newest first, in pages (`?limit=60`, then `&cursor=<nextCursor>` until it is null, `?starred=1`); rows are previews without replay action logs. Range key lists are omitted too if the hand has its scenario text
- `GET /api/searches/[id]` — the full saved hand
- `DELETE /api/searches` — delete every non-favorite
- `POST /api/searches` — save a hand. Past the per-user cap it replaces the least-recently-used unstarred calculator hand. Replays and favorites stay, and the save returns `409 history_full` when only those are left. A replay in which two seats now belong to one player profile returns `409 session_conflict`, here and in imports with `preserveExisting`. An optional client-made `id` (20 to 40 lowercase letters and digits) updates that row when the hand is saved again. A save without `favorite` never changes a starred row
- `POST /api/searches/import` — optional session saves use `{ items, preserveExisting: true }` with up to 100 distinct hand IDs per request (1 MiB maximum). Each transaction returns `stored` entries with the saved ID, source ID and duplicate status. A saved replay with a lower `importVersion` takes the new reading of the same hand and keeps its star, name, flags, hidden seats, player links and dates. A nickname that the user made PokerLab forget does not come back. If new hands would exceed storage, the batch returns 409 without removing earlier hands. Legacy requests without this option retain the 25-item limit. Past the cap they replace the least-recently-used unstarred calculator hands, and new hands that still do not fit are counted as `dropped`.
- `PATCH /api/searches/[id]` — toggle favorite, rename, or touch (mark recently used)
- `DELETE /api/searches/[id]` — delete a hand
- `GET /api/export` — signed-in hand export. Pass the returned `nextCursor` as `cursor` until it is null. The default page contains up to 100 hands. Pass `?limit=500` for larger pages or `?reports=1` to page separately through personal measurements. Responses target 3.5 MB.
- `GET /api/billing/status` — current plan, save cap, and usage; a visitor gets the Free defaults with `signedIn: false`
- `POST /api/billing/checkout` — start a Stripe Checkout session (`{ interval: "month" | "year" }`)
- `POST /api/billing/sync` — read the account's subscription from Stripe on the way back from checkout, in case the webhook is late
- `POST /api/billing/portal` — open the Stripe Customer Portal
- `POST /api/webhooks/stripe` — Stripe webhook (signature-verified)
- `GET /api/share` — list your short links
- `POST /api/share` — create a short link (Pro; `{ kind: "scenario" | "replay", payload, name? }`)
- `GET /api/share/[code]` — resolve a short link (public)
- `PATCH /api/share/[code]` — rename · `DELETE /api/share/[code]` — delete
- `GET /api/ranges` · `POST /api/ranges` — list / save a range (`{ name, keys }`). Repeating an identical save returns the stored range
- `PATCH /api/ranges/[id]` · `DELETE /api/ranges/[id]` — rename or replace keys / delete
- `GET /api/solves` · `POST /api/solves` — list / save a solver spot (`{ name, config, summary }`). Repeating an identical save returns the stored solve
- `PATCH /api/solves/[id]` · `DELETE /api/solves/[id]` — rename / delete
- `GET /api/players` · `POST /api/players` — read profiles or use `identify`, `link`, `rename`, `merge`, `unlink` or `track`. Once the user has a profile, `identify` answers `409 seat_conflict` for a seat with `isSelf: true` that is saved as another player or sat in the same hand as the user. In the first case `linkSelf: true` joins that player to the user. `unlink` also separates the user’s only ID. An ID separated from the user comes back with `other: true`. Free can track three opponents. `resetStats` retains names and aliases. `deleteOpponent` removes the profile. Send the linked IDs on screen as `refs` with either one. It answers `409` if they changed. `resetAll` requires `confirmation: "RESET"`. These operations leave personal results and bankroll intact.
- `GET /api/observations` · `POST /api/observations` — fetch up to 4,000 deals or 3.5 MB per page (optional `sessionId` and `cursor`) or record up to 250 observations per request. `uncounted` names up to 5,000 deals whose observations are removed, such as bomb pots that an older release stored. No hole cards or action logs are stored here. `POKERLAB_MAX_OBSERVATIONS` optionally sets a positive integer limit per account. A batch exceeding that limit after deduplication returns `409 observation_limit`. Existing observations and prior successful batches survive. Repeated batches are safe to retry. This does not limit browser screening or the hand library.
- `GET /api/stats/hands` — basic saved hand stats on Free and full results on Pro. Both stats endpoints default to 100 hands and support `?limit=500`. Hands favorited in the replayer are left out here. Missing or outdated stats include a full replay for recalculation.
- `POST /api/stats/backfill` — store client-computed stats on older imported hands
- `GET /api/stats/review?sessions=1` — list saved imports, most recently played first. Use `/api/stats/review` to page through saved replays or add `?session=<id>` for one session. The browser screens the hands and shows up to five key hands on Free or all on Pro.
- `PATCH /api/stats/review` — set or clear a player's flag using `{ id, hero, flagged }`. Updates only that seat in the owned replay's `reviewFlags` JSON. No schema migration is required.
- `GET /api/training` · `POST /api/training` — signed-in training progress and practice sessions.

### Saved sessions

`GET /api/sessions?list=1` lists reports, replay counts, favorites, ledger links and table observation counts. Legacy groups can contain only replays, a ledger or table observations. `GET /api/sessions` returns `{ items, nextCursor }` with up to 4,000 measurements or 3.5 MB per page. Filter by `session` and continue with `cursor`. Match optional replays by `handId` to count each deal once.

Send same-origin JSON to `POST /api/sessions`. Each operation uses the authenticated account.

- `{ op: "check", handIds, id }` looks up up to 1,000 deals. The response includes matching IDs, the stored seat, the session name, importer number and any review flags of saved replays, and the saved sessions that already hold these deals, with their IDs. The optional `id` adds the session under which this game was saved, even if it holds none of the deals. `currency` is the sign of a report in another currency than dollars. `legacy` marks a session without a report.
- `{ op: "save", session, expected, offset, items, final, uploadId }` stores all of the player's measured hands in batches of up to 500 (3.5 MB). Send the total personal hand count and zero-based offset. Multiple batches require a unique `uploadId` shared across the file and its retries. Keep session metadata and batch boundaries unchanged. `session.importVersion` names the importer that read the file. It is returned with each hand, so the web app can ask for a new import of older reports. Saved replays of these hands take the currency of the report. `session.currency` (`$`, `€`, `£` or `¥`) is the one chosen for a PokerNow ledger. It also changes the other hands, replays and table observations of this session. Until the final batch passes all checks, earlier reports and legacy replays remain available. Use the final session ID and label for later writes.
- `{ op: "rename", id, label }` updates the report, replays and linked ledger.
- `{ op: "archive", id, keepFavorites }` frees replay slots while retaining the complete report, bankroll and observations. Favorites remain unless explicitly removed. Replays from the user’s own seat that the report lacks also remain, and `kept` counts them.
- `{ op: "delete", id, confirm: "DELETE" }` removes the report, all its replays including favorites, its linked ledger and observations unique to that session. Other sessions retain shared observations. To prevent late batches from restoring deleted history, any in-progress uploads for this account must restart after deletion. Replays sent with `reported: true` and observations sent with `?reported=1` return `409 session_conflict` once the report is gone. Date-only legacy buckets cannot be edited as one session.

### Bankroll

All `/api/bankroll` requests use the signed-in account. Send same-origin JSON for writes. The browser parses exports, matches player IDs and computes session scores locally. The API stores only explicitly saved summaries, independently of the hand storage limit.

- `GET /api/bankroll` returns `{ plan, records, nextCursor }` in key order. Pass `?cursor=` for the next page of up to 24 entries. Use either `?key=` or `?session=` alone for a single entry.
- `POST /api/bankroll` takes `{ record, version }` up to 128 KiB. Use `null` for a new entry or its last `updatedAt` value to replace it. An account holds up to 5,000 entries.
- `DELETE /api/bankroll` takes `{ key, version }` using the same `updatedAt` value. This leaves saved hands intact.

Each record includes `key`, optional link `sessionId` (null if unlinked), `label`, `hero`, `unit`, `start`, `end`, `minutes`, `buyIn`, `buyOut`, `stack`, `net` and `opponents`. Use UTC ISO timestamps and null for unknown timing fields. Store money in integer hundredths and chips in whole units. Net must equal buy-out plus remaining stack minus buy-in. Pro can save up to 500 opponent names and net results. Free submits and receives an empty opponent list. An update with an empty list keeps the saved opponents. Raw ledgers and PokerNow player IDs stay out of the record.

The API returns `403` for Free writes with opponent data and `409` for duplicate keys, conflicting session links, stale versions or attempts to replace a completed result with an older snapshot. Reload the existing entry before retrying. A new link to a session that no longer exists and a new entry beyond the limit also return `409`. Repeating an identical save or a removal that already took effect succeeds.

### Training

`GET /api/training` returns `{ plan, remaining, resetIn, history, bank, saved, nextCursor }`, and on the first page for Pro also `months`. `resetIn` is the time in milliseconds until the daily allowance renews at midnight UTC. History lists completed runs newest first. The bank lists the earliest due exercises first, and `saved` counts all of them. Free shows the five latest reports and up to 25 bank entries, those it can practice first. The latest 1,000 Free reports stay stored for an upgrade. Older ones are summarized by month and mode in `months`. Pro has no daily limit (`remaining: null`). On Pro, append both arrays from each response and pass `nextCursor` as `?cursor=` until it is null. A page holds up to 50 summaries and 500 bank entries.

Send same-origin JSON to `POST /api/training` (256 KiB maximum). Successful responses include `{ plan, remaining }`. A Free account that kept more than 25 bank entries from Pro gets no new ones. The answer to a finish then gives the number left out as `skipped`.

- `{ op: "start", id, mode, count, custom }` reserves 1–100 exercises. Generate a unique ID per run and reuse it for retries. Free includes 20 exercises per UTC day across preflop, equity, odds, river previews (one per run) and mistake practice. Personal practice has a separate five-hand limit per Free run. Sizing, ranges, exploit, texture and custom settings require Pro. A reservation counts at start, even if the player stops early.
- `{ op: "finish", id, summary, changes }` completes the reserved run once. The summary includes counts, time, EV loss and breakdowns by street and position. Each `{ key, item }` schedules a mistake or removes it when `item` is null. The summary and bank changes commit together. A retry cannot recreate a previously removed item. The bank keeps generation settings and a seed or a reference to an owned saved replay. If that replay was deleted during the run, its mistake is stored as archived. If the client's clock is off by five minutes or more, the report and due dates are counted from the server's time. Temporary hands, cards and action logs stay out of training storage.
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
If the version cannot be read, that one request is accepted and the error logged.
Old sessions without a version remain valid until the account's first reset.
There is no database migration or email service to configure.

## License

MIT
