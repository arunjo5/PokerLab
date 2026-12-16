# PokerLab — Frontend

Texas Hold'em analytics: Monte Carlo equity, range analysis, pot odds/MDF, a heads-up river CFR solver (GTO or exploit mode against imported opponent tendencies), and a hand replayer fed by PokerNow, PokerStars and GGPoker hand histories.

## Stack

- Vite + React 18 (JavaScript)
- The poker engine runs in-browser (Monte Carlo in a Web Worker). Accounts, saved hands, and billing talk to the backend over `/api`.
- Plan limits (save cap, import cap, library caps) come from `/api/billing/status` and are enforced server-side. `DEFAULT_LIMITS` in `AuthContext.jsx` mirrors them only so the plans page can paint before that call returns.

## Run locally

```bash
cd frontend
npm install
npm run dev
```

Then open http://localhost:5173.

The calculator, replayer and solver work on their own. Everything tied to an account —
signing in, saved hands, imports, session stats, billing — needs the backend running on
port 3000, which `vite.config.js` proxies `/api` to. See [`../backend/README.md`](../backend/README.md).

In production the same `/api` path is a Vercel rewrite to the backend deployment, and
`/s/:code` rewrites to `index.html` so Pro short links resolve inside the SPA.

### Website routes

The public homepage at `/` links to `/calculator`, `/solver`, `/replayer`, and
`/pricing`. The homepage sample opens the same flop in the calculator. With a
hand in progress, the secondary action goes to the Pro tools to preserve that hand.
The same sample sessions are available on the homepage and at `/demo`.
It uses fictional hands and runs in the browser without an account. Bookmark
`/calculator` to open the table directly. Existing shared hand links still work.

Signed-in users can visit `/library`, `/analytics`, and `/account`. A one-time
recovery code for a username account must be generated before losing the
password. The account page exports saved hands as JSON, including player names
and any known cards. Treat those files as private.

Set `VITE_SUPPORT_EMAIL` at build time to give `/contact` an email destination.
By default it points to the public GitHub issue tracker and asks users to omit
sensitive details. Review the contact, privacy, and terms copy in
`src/Information.jsx` before publishing.

### Private Pro workspace for development

Run `npm run dev:pro` from `frontend/` and open [local analytics](http://127.0.0.1:5174/analytics).
The separate development server signs you in as Alex. The account menu identifies the **Local Pro** account and confirms that billing is disabled.
It starts with three fictional sessions, two recurring opponents, starred replays,
two saved ranges and a pair of river solves. Try imports, saves, exports, and local
short links here without a database, password, or payment.

This server accepts loopback requests only. Every browser connecting to this
server shares one development account and sign-in state. After signing out,
choose **Continue as Local Pro** to return. The local API handles all requests,
including writes. It never forwards requests to the real backend. OAuth, password
management and Stripe are unavailable. Use only sample data.

Edits persist in `~/.pokerlab/local-pro-v1.json` outside the website. To start
fresh, stop the server, move that file to a backup location and restart
`npm run dev:pro`. The standard development server, production build and public
playground do not mount this private API.

## Build for production

```bash
npm run build      # outputs to dist/
npm run preview    # serves the production build locally
```

`npm run lint` (ESLint) and `npm run test` (Vitest) cover linting and tests.

## Project structure

```
frontend/
├── index.html              entry HTML, loads /src/main.jsx
├── vite.config.js
└── src/
    ├── main.jsx            ReactDOM.createRoot
    ├── App.jsx             top-level layout, state, modals
    ├── Site.jsx            navigation, homepage and footer
    ├── navigation.js       route names, document titles and redirect state
    ├── Playground.jsx      interactive public demo with sample hands
    ├── Information.jsx     help, contact, company and policy pages
    ├── Account.jsx         plan, appearance, exports and recovery
    ├── styles.css          tool styles and dark/light theme variables
    ├── site.css            website and shared responsive layouts
    ├── playground.css      public demo layouts
    ├── trust.css           dialogs, previews and workspace adjustments
    ├── pokerEngine.js      deck, 7-card evaluator, Monte Carlo equity
    ├── equityWorker.js     runs the simulation off the main thread
    ├── replayerEngine.js   betting/positions/frame logic
    ├── Replayer.jsx        hand replayer + step-through playback
    ├── solverEngine.js     heads-up river CFR+ solver, node locking + best response for exploit mode
    ├── solverWorker.js     runs the solve off the main thread
    ├── SolverView.jsx      solver setup -> solving -> results flow
    ├── SolverSetup.jsx     board/range/bet-size configuration + villain model
    ├── SolverResults.jsx   strategy grid + exploitability / exploit readouts
    ├── solverBits.jsx      shared solver UI (range thumbnail, legend)
    ├── solver.css          solver styles
    ├── pokernowImport.js   parse PokerNow JSON exports into replayable hands
    ├── pokernowCsv.js      parse the PokerNow .csv text log into the same raw hands
    ├── handHistory.js      parse PokerStars and GGPoker text histories into the same raw hands
    ├── scenario.js         scenario <-> URL state
    ├── shareCodec.js       compact share-link encoding (lz-string)
    ├── replayShare.js      share encoding for replays
    ├── shareLinks.js       Pro short links (/s/<code>) client + URL helpers
    ├── api.js              fetch wrapper for /api
    ├── library.js          saved ranges + saved solves client
    ├── LibraryContext.jsx  account library state (ranges, solves, caps)
    ├── SolverSaved.jsx     saved-solves panel + save control
    ├── sessionStats.js     hero stats + opponent river tendencies from imported replays
    ├── statsHands.js       loads every imported hand for stats and opponent profiles
    ├── StatsView.jsx       Session stats page (Pro)
    ├── Info.jsx            gold (i) tooltip
    ├── Menu.jsx            themed dropdown
    ├── hooks.js            useFlash (self-clearing toast state)
    ├── Cards.jsx           card chips and glyphs
    ├── Pickers.jsx         CardPicker (52-card grid) + RangePicker (13x13)
    ├── Seat.jsx            PlayerSeat + range thumbnail
    ├── HistoryDrawer.jsx   saved-hand history panel
    ├── PlansView.jsx       Free vs Pro plans page
    ├── UpgradePrompt.jsx   shown once when a free account fills its history
    ├── ShareModal.jsx      share-link modal
    ├── UploadModal.jsx     hand-history import (PokerNow, PokerStars, GGPoker); hands go up in
    │                       batches and are deduped by the site's hand id
    └── AuthContext.jsx     session, plan, and billing state from the backend
```
