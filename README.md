## PokerLab

#### Texas Hold’em analytics with session review, interactive training, and a heads-up river solver.

<p>
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="pokerlab-calculator-light.png" />
    <img src="pokerlab-calculator.png" width="49%" alt="Three-way flop equity in PokerLab" />
  </picture>
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="pokerlab-solver-light.png" />
    <img src="pokerlab-solver.png" width="49%" alt="River strategy grid with pocket kings selected" />
  </picture>
</p>

[PokerLab](https://pokerlab.dev) uses Monte Carlo simulation to calculate equity for up to nine players. Set each player’s cards or range and compare equity with pot odds. The river solver uses CFR+ to estimate a GTO strategy for your chosen bet sizes.

Import a PokerNow, PokerStars, or GGPoker hand history to screen the full session in your browser. Save the complete report and choose which hands to replay or practice. Pair a PokerNow log with its ledger CSV to track your bankroll.

Track your results and study up to three opponents for free. Pro adds session comparisons, detailed grades, unlimited opponent profiles, and custom drills. The exploit solver uses an opponent’s river tendencies to estimate the gain over GTO play and the risk if they adjust. [Try sample hands](https://pokerlab.dev/demo).

## Architecture

```text
+----------------------------------------------------------+
|                     Users / Browsers                     |
|                                                          |
|                       pokerlab.dev                       |
+----------------------------------------------------------+
                             |
                           HTTPS
                             |
+----------------------------------------------------------+
|              Frontend  ·  Vite + React SPA               |
|                                                          |
|     Equity calculator · Hand replayer · River solver     |
|     Session review · Analytics · Bankroll · Training     |
|         Hand history imports · Library · Sharing         |
|  Web Workers · Monte Carlo · CFR+ · Screening · Scoring  |
+----------------------------------------------------------+
                             |
                /api/*  ·  same-origin proxy
                             |
+----------------------------------------------------------+
|                 Backend  ·  Next.js API                  |
|                                                          |
|         NextAuth v5 · Credentials + Google · JWT         |
|        /api/searches · /api/stats · /api/bankroll        |
|        /api/training · /api/ranges · /api/solves         |
|     /api/share · /api/billing · /api/webhooks/stripe     |
+----------------------------------------------------------+
                             |
                             |
+----------------------------------------------------------+
|                     Data & Services                      |
|                                                          |
|  Neon Postgres (Prisma) · Upstash Redis · Google OAuth   |
|             Stripe Checkout · Billing portal             |
+----------------------------------------------------------+
```

## Quick start guide

With Node.js 24 for the backend and 22 for the frontend, [configure the backend](./backend/README.md#setup) and run each server in a separate terminal from the repository root.

```bash
# Frontend (Vite + React)
cd frontend
npm ci
npm run dev          # http://localhost:5173

# Backend (Next.js, NextAuth, Prisma)
cd backend
npm ci
npx prisma db push   # development database
npm run dev          # http://localhost:3000
```

For a standalone Pro preview with sample hands, run `npm run dev:pro` in `frontend/`.

## Tests

```bash
npm --prefix frontend test     # poker engines, imports, analytics, training, and UI
npm --prefix backend test      # API routes, authentication, plan limits, and billing
```

See [`frontend/README.md`](./frontend/README.md) and [`backend/README.md`](./backend/README.md) for details, and [`backend/setup.md`](./backend/setup.md) for the auth, database, rate-limiting, and deployment walkthrough.

## License

MIT
