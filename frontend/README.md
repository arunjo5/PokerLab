# PokerLab — Frontend

PokerLab runs equity calculations, hand replay, session review, and interactive training in the browser. Import hands from PokerNow, PokerStars, or GGPoker, track results with PokerNow ledgers, and study heads-up rivers with the GTO and exploit solver.

## Stack

- Vite + React 18 (JavaScript)
- Web Workers handle Monte Carlo equity, CFR+ river solves, hand screening, and scoring. Accounts, saved data, and billing use the backend over `/api`.
- The server enforces storage and library caps and reports them via `/api/billing/status`. Both plans screen the entire file (up to 25 MiB). Storage is separate, with 500 hands on Free and 10,000 on Pro by default.

## Session review

Selecting a player starts a local Web Worker and opens a temporary review. It survives switching tools in the tab. Closing or replacing the session, signing out or reloading clears it. Stripe checkout and the billing portal replace the page, so the app asks first while a review, a ledger or practice with unsaved hands is open. Save session writes compact personal statistics for all playable hands and any table observations and linked ledger. Selected replays use separate batches of up to 100 hands and 800 KiB. A failed batch can be retried without resending confirmed rows. Saving preserves existing library entries, but corrects replays that an older importer read or that have no seat yet. Unsaved flags live in memory and are saved with the session, including flags on hands already in the library.

Under **Analytics → Review** (`/analytics/review`), choose an import and review the selected player's decisions. Imports without a known owner prompt for a player. The browser screens each playable hand, ranks it once by the most significant decision, and excludes absent seats and sit-outs. Automatic picks are study prompts, independent of the eventual winner. Flags are saved by hand and seat, separately from favorites.

Free shows up to five picks per session. Pro includes all picks and on-demand analysis. The UI applies this limit to the user's own replay data using the plan and the API's preview limit. Cash and chips stay separate. Pot odds exclude rake and further betting. Revealed hands are labeled as hindsight. For supported heads-up rivers, Compare EV uses the existing solver worker with the recorded sizing and known cards or an explicitly chosen range. Off-tree actions do not receive an EV estimate.

### PokerNow imports and bankroll

1. Open **Import** and choose a PokerNow replayer JSON or game log CSV, a ledger CSV, or both together. Each file can be up to 25 MiB. You can add the second file before choosing a player.
2. Check the units and select your player. PokerLab matches player IDs and checks table IDs and play times when available. If only player IDs match, verify the session yourself. Paired imports use whole chips when the log does. PokerNow logs name no currency, so choose it for a cash game. A log imported again without its ledger keeps the currency of the saved session. Check the amount preview because integer ledger values can represent either cents or whole currency units.
3. A pair opens **Session report** with any difference between the net from hands and the ledger result. A ledger alone opens **Analytics → Bankroll** (`/analytics/bankroll`). Choose **Save session** for a pair or **Save to bankroll** for a standalone ledger. Pro also saves other players’ names and net results. Keep all, key or selected replays, or save statistics only.

Both plans track net results, buy-ins, cumulative results and session history. Bankroll uses only saved ledger totals, with each currency and whole chips tracked separately. PokerNow moves a stack to the buy-out column only when the player quits, so a stack left on the ledger counts toward the totals. Import the ledger again if it was exported during a game. Pro adds date filters, a UTC calendar, drawdowns and shared table results. Hourly is available on both plans and uses total net divided by table hours across completed, timed sessions. Gaps between stints are excluded.

### Session reports

The report uses every playable hand for your seat in the current file, including unsaved hands. Reopen saved reports in **Library → Sessions**, even after archiving replays. Reimport older logs to complete legacy reports. A PokerStars or GGPoker file is saved as one session per sitting. A break of more than six hours ends a sitting. Hand timestamps take priority over session metadata, ledger dates and a manual date. Unknown dates stay undated. The import and flag times are separate. Review VPIP, PFR, 3-bet opportunities, opponent tendencies and recurring patterns, compare earlier sessions or start a related drill.

The score averages supported decisions on a 100-point scale. It requires five graded decisions overall and three for each street score. Preflop considers position, stack depth, sizing and players dealt in, with separate heads-up, short-handed and full-ring benchmarks. Flop and turn check heads-up all-in calls and folds against two example ranges. Only the first supported heads-up river decision per hand can contribute solver-estimated EV loss. The browser starts up to eight postflop checks, largest pots first. Choose **Analyze remaining** to finish the queue. Missing cards and inconclusive checks stay ungraded. Read the coverage and confidence alongside the score. Results depend on the assumed ranges and available bet sizes.

## Cross-session analysis

Analytics reads saved imports from the account’s paginated session and replay endpoints and separates cash currencies from tournament chips. Unsaved hands stay in Session review. A worker checks the selected group after the last page arrives. The tabs and Training share the loaded hands in memory for up to two minutes. Refresh, edits to saved hands and account changes invalidate the cache.

- **Leaks** (`/analytics/leaks`) checks recurring patterns by table format. Each check uses the available opportunities and a minimum sample size. Open the supporting hands to verify the context or choose Practice for a related set. Free shows up to two findings. Pro compares results over time.
- **Performance** (`/analytics/performance`) previews aggression and showdown rates. Pro adds results by position, a starting hand matrix, session trends and on-demand EV comparisons for eligible heads-up river decisions. The EV gap uses editable ranges and the available actions. It is independent of the recorded payout.
- **Opponents** (`/analytics/opponents`) tracks up to three players on Free. Use **Match players** to group guest IDs before screening, then **Save player stats** to store names and compact observations from the whole table. Observer imports leave personal stats and bankroll alone. Edit or unlink IDs in **Manage players**. Pro compares responses to you and other players and loads river rates into the exploit solver.

## Training

Open `/training` while signed in, or choose **Practice session** in Review. The eight modes use curated scenarios, seeded variations and generated deals. Intermediate and advanced equity alternate exposed hands with ranges. Equity enumerates all legal runouts and weights each unblocked combination equally. Scores cover verifiable answers on the first attempt. Preflop and river guidelines are ungraded. Personal practice hides later actions, opponent cards and the recorded choice until feedback.

Free includes 20 exercises per UTC day across daily plans, standalone drills and mistake reviews, 25 bank spots, the last five reports and separate practice from up to five key hands per session. Starting a set reserves the exercises. Pro offers all modes, unlimited sets of up to 100 decisions each, custom settings, a timer, deferred feedback, the full bank and history. Saved opponent profiles in the exploit trainer require 20 river opportunities and blend each observed rate with 20 baseline observations.

**Today’s practice** combines a saved pattern, a focus skill or recent misses, and up to two due reviews in a set of up to ten. Players without prior results get a rotating set of fundamentals. **Progress** groups completed sessions by Monday UTC and shows Pro players eight weeks of skill trends, decision accuracy and review outcomes. Weekly targets are stored per account in this browser. Older summaries still count toward totals but lack decision and mistake breakdowns.

On supported heads-up rivers the solver worker starts at the decision with assumed ranges. Users can edit both ranges. Estimates compare modeled actions at the displayed sizes. Answers without one are estimated when the set is finished, for up to ten seconds. Gaps of 0.5 bb or more enter the bank along with missed questions, timeouts, bookmarks and uncertain answers. An answer that matches the exercise's own baseline is never filed as a gap and adds no EV loss, because the guideline and the estimate use different assumptions. The same goes for folding a personal hand that only beats bluffs to a river bet of 75% of the pot or more, because the example ranges ignore the bet size. A clean review moves the next due date out. On Pro, an EV gap moves on only after a new estimate or the baseline answer. Session summaries and exercise references use `/api/training`. A set in progress is kept in `sessionStorage`, so a reload continues it without a second charge. Unsaved personal hands and their bookmarks stay in memory. Apply the backend's additive Prisma schema update before deployment.

## Run locally

```bash
cd frontend
npm ci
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

Signed-in users can visit `/library`, `/training`, `/analytics`, and `/account`. A one-time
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

`backend/integration/localPro.postgres.mjs` sends the same requests to this server
and to the real API and compares the answers. Extend its list when a route changes.

## Build for production

```bash
npm run build      # outputs to dist/
npm run preview    # serves the production build locally
```

`npm run lint` (ESLint) and `npm run test` (Vitest) cover linting and tests. For visual checks against the local fixture, run `npx playwright install chromium --only-shell` once, then `npm run test:ui`. To test session saves against PostgreSQL, build both apps, set `POKERLAB_TEST_DATABASE_URL` to the disposable local `pokerlab_phase5_test` database with the current schema, then run `npm run test:stack`. This creates test accounts and data.

## Project structure

```
frontend/
├── index.html              entry HTML, loads /src/main.jsx
├── vite.config.js
├── dev/                    Local Pro server and sample account
└── src/
    ├── main.jsx            ReactDOM.createRoot
    ├── App.jsx             top-level layout, state, modals
    ├── ErrorBoundary.jsx   message and Reload button when a page fails to load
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
    ├── ledgerImport.js     Parse PokerNow ledgers and match players to hand logs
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
    ├── statsHands.js       paginated stats for Overview and the solver
    ├── StatsView.jsx       Session stats and period comparisons
    ├── ReviewView.jsx      Session selection, ranked decisions and manual flags
    ├── SessionReport.jsx   Playing stats, score, linked ledger and opponents
    ├── sessionGradeWorker.js  runs session checks off the main thread
    ├── sessionGrading.js   Supported decision checks and score coverage
    ├── BankrollView.jsx    Ledger previews, saved results and deletion
    ├── reviewSession.js    Replay paging, player identities and hand ranking
    ├── handReview.js       Decision screening using pre-action replay state
    ├── DecisionAnalysis.jsx  Equity, range selection and EV comparisons
    ├── reviewAnalysis.js   River solver setup and decision mapping
    ├── CoachingView.jsx    Saved patterns, performance and opponent profiles
    ├── opponentProfiles.js Player tendencies and exploit solver setup
    ├── coachingInsights.js Cross-session screening and result calculations
    ├── TrainingView.jsx    Practice sessions, mistake bank and reporting
    ├── dailyPractice.js    Targeted drills and due reviews
    ├── trainingProgress.js Weekly totals and trends by skill
    ├── trainingCatalog.js  Seeded drills using trainingScenarios and trainingMath
    ├── trainingPersonal.js Reconstruct a decision from prior actions
    ├── trainingSolve.js    Compare actions from a specific river decision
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
    ├── UploadModal.jsx     hand history and ledger file selection
    ├── sessionScreenWorker.js  hand conversion and screening
    ├── saveSession.js      batch saves and retries
    └── AuthContext.jsx     session, plan, and billing state from the backend
```
