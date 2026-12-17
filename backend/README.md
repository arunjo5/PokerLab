# PokerLab — Backend

Auth and persistence for PokerLab. Equity is computed client-side in the frontend; this service handles accounts, the saved-hand API (LRU-capped per user, by plan), Pro billing, and rate limiting.

## Stack

- Next.js 14 (App Router) + TypeScript
- Auth.js (NextAuth v5): username/password (bcrypt) + optional Google, JWT sessions
- Prisma + PostgreSQL (Neon)
- Upstash Redis for rate limiting (in-memory fallback when unset)
- Stripe Checkout, Customer Portal, and webhooks for the Pro plan (optional)

## Setup

```bash
npm install
```

Create `.env`:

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

# Pro plan via Stripe (optional — Pro stays hidden in the UI until the secret key
# and both price ids are set; the webhook secret is only needed to sync subscriptions)
STRIPE_SECRET_KEY=""
STRIPE_WEBHOOK_SECRET=""
STRIPE_PRICE_MONTHLY=""
STRIPE_PRICE_YEARLY=""
APP_URL="http://localhost:5173"   # where Stripe sends users back
```

Then:

```bash
npx prisma db push        # create the schema
npm run dev               # http://localhost:3000
```

See [setup.md](./setup.md) for the full auth/DB walkthrough (Google OAuth, Neon, production).

## Scripts

- `npm run dev` / `npm run build` / `npm run start`
- `npm run lint` — next lint
- `npm run test` — Vitest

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
│   ├── api/billing/              status, Stripe Checkout + Customer Portal sessions
│   ├── api/webhooks/stripe/      signed webhook that mirrors subscriptions onto users
│   ├── api/share/                Pro short links: create + list, resolve/rename/delete one
│   ├── api/ranges/               saved ranges (per-plan cap)
│   ├── api/solves/               saved solver spots (per-plan cap)
│   ├── api/stats/                session review, Pro hand stats and backfill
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
│   ├── gate.ts                   csrf + session + rate-limit gate for mutating routes
│   └── stats.ts                  Pro gate + per-hand stats validation
└── types/next-auth.d.ts
```

## Data model

Prisma models in `prisma/schema.prisma`:

- `User` — account, plan, and Stripe customer/subscription fields
- `Account` · `Session` · `VerificationToken` — Auth.js tables
- `Search` — a saved hand or replay, LRU-pruned past the plan cap; `(userId, handId)` is unique so an imported hand can only land once
- `ShareLink` — Pro short links keyed by a public `code`
- `SavedRange` · `SavedSolve` — the per-account library, each capped by plan

## API

- `GET /api/health` — liveness check; a daily Vercel cron hits it so Neon and Upstash never idle out
- `POST /api/auth/signup` — create a username/password account
- `POST /api/recovery` — issue or redeem a one-time code for a username/password account
- `GET /api/searches` — list saved hands, newest first, in pages (`?limit=60&cursor=<id>`, `?starred=1`); rows are previews, so range key lists and replay action logs are omitted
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
- `GET /api/stats/hands` — imported hands with their stored per-hand stats (Pro; rows never analysed, or analysed by an older stats version, come back with the full replay so the client can re-analyse them)
- `POST /api/stats/backfill` — store client-computed stats on older imported hands (Pro)
- `GET /api/stats/review?sessions=1` — list the signed-in player's imports. `?session=<id>&cursor=<id>` pages through that import's original replays without the Pro stats. The browser performs the screening and applies the plan preview limit (3 on Free, unlimited on Pro).
- `PATCH /api/stats/review` — set or clear a player's flag using `{ id, hero, flagged }`. Updates only that seat in the owned replay's `reviewFlags` JSON. No schema migration is required.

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
