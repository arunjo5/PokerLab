import React from 'react';
import { ArrowRight } from 'lucide-react';
import { RouteLink } from './Site.jsx';

const sections = {
  help: ['Help center', [
    ['Import a session', 'Sign in, choose Import in the navigation or Import hand history in your account menu, then select your file. Pick your player to screen every hand you played. Choose Save session to keep the full report and select which replays to keep. Preview hands before choosing them by flag, number or range. Files can be up to 25 MB.'],
    ['PokerNow', 'Select the original game log (JSON or CSV) and ledger CSV together, then choose your player. Check the units against your buy-in. The session report compares the result from your hands with the ledger. You can also import either file on its own.'],
    ['Match players', 'In a PokerNow import, open Match players to name a guest or link another ID to an existing player. Confirm suggested matches yourself. Saving the session records the names and tendencies of everyone at the table. Use Manage players in Analytics → Opponents to rename, merge or unlink IDs.'],
    ['Hands you missed', 'Choose your player to score only hands you played. In a PokerNow import, choose Study opponents only to review a table without a personal score or bankroll entry. Use the dates in Analytics to filter by when hands were played. Undated hands appear under All dates.'],
    ['Track results', 'Save a paired session to include the ledger in Bankroll. For a ledger alone, choose Save to bankroll. Hourly rates use completed sessions with recorded table time. Chips still at the table count toward your result. If you save a ledger during a game, import it again when the game is over.'],
    ['Read a session score', 'Open Session report in Review. Scores need at least five graded decisions. Preflop accounts for table size, position, stack depth and sizing. Flop and turn checks compare heads-up all-in prices with equity against two example ranges. Only supported heads-up river decisions use the solver. Check coverage and the hands behind the score. Reopen a report in Library → Sessions. Archiving replays leaves the report intact.'],
    ['PokerStars and GGPoker', 'Export English-language Texas Hold’em hand histories as plain text (.txt). Use the original hand history, including the header and summary. Tournament summaries alone don’t contain the action. Opponent stats for these sites come only from the replays you keep.'],
    ['Check your import', 'A hand may be skipped if the file is incomplete or the chips don’t add up. Bomb pots, All-In or Fold, Omaha, other games and hands dealt while you were away count toward your net result but not your playing stats or score. PokerLab checks hand IDs for duplicates. If a save fails, retry the remaining hands from Session review.'],
    ['Review a session', 'Open Analytics and select Review. PokerLab screens the hands you played for large calls, folds, unusual bets and possible missed value. Flags are study prompts. They don’t establish that you made a mistake. Use All hands to flag other hands for later. Free shows up to five picks per session. Pro adds the full queue and deeper analysis.'],
    ['Practice a decision', 'In Training, choose Practice your hands to replay key decisions with the outcome hidden. Select a saved session or import a file. A playable hand needs your hole cards and a recorded decision. Free includes your top five picks per session, plus 20 daily exercises across standalone drills and the mistake bank. Starting a set uses those exercises. The allowance resets at midnight UTC.'],
    ['Find patterns across sessions', 'In Analytics, open Leaks to see repeated decisions across saved sessions. Check how often the spot came up, replay the hands behind the finding or choose Practice to work on similar decisions. Small samples and partial legacy imports can skew the results. Performance separates cash currencies and tournament chips.'],
    ['Study an opponent', 'Open Opponents in Analytics to see how a player acts by street, position and bet size. Check the number of opportunities behind each rate. In the exploit solver, review the ranges and bet sizes before comparing strategies.'],
    ['Plan today’s practice', 'Training combines a pattern from your saved hands, recent results and up to two due reviews. The set counts toward your daily exercises when you start it. In Progress, Pro players can set a weekly goal and review results for each week starting Monday at midnight UTC.'],
    ['Read a training report', 'Only first attempts on questions with a verifiable answer count toward accuracy. Strategy baselines give you a line to compare with your own. Pro estimates EV on supported heads-up rivers using the ranges and sizes shown. Try editing the opponent range to see how your decision changes.'],
    ['Review mistakes', 'Finish a session to collect missed questions, timeouts, unsure answers and bookmarks. Pro also collects estimated EV gaps of 0.5 bb or more, except where your answer matches the baseline or you fold a hand that only beats bluffs to a big river bet. Choose Due now to practice the next set. A clean review extends the interval before a hand comes up again.'],
    ['Calculate equity', 'Select any two seats and choose hole cards or ranges. Deal the flop, turn and river to update equity. For pot odds, enter the pot before the opponent’s bet and how much you need to call.'],
    ['Study the river', 'In Solver, set five board cards, both players’ holdings, the pot and effective stack. Select the bet sizes you want to study. Results apply to that heads-up river and the selected sizes. The exploit solver models the opponent’s first river decision.'],
    ['Recover your account', 'For username accounts, generate a one-time code in Account settings before you need it. Use Forgot password at sign-in with that code. If you signed up through Google, use Continue with Google.'],
    ['Manage billing', 'Open Account settings, then Manage subscription. Stripe handles payment details and cancellation. Export your hand history before changing plans.'],
  ]],
  about: ['About PokerLab', [
    ['Built for hand review', 'PokerLab brings equity calculations, hand histories and heads-up river analysis into one workspace. Start with a hand you remember or import a session from PokerNow, PokerStars or GGPoker.'],
    ['How the tools work', 'The calculator runs Monte Carlo simulations in your browser. The solver uses counterfactual regret minimization to estimate strategies for the river. Pro adds detailed session analytics and lets you model opponent tendencies using the hands you import.'],
    ['Limits of the analysis', 'Results depend on the ranges, bet sizes and observations you provide. Small samples carry more uncertainty. PokerLab is designed for study away from the table.'],
  ]],
  updates: ['What’s new', [
    ['Clearer playing stats', 'VPIP and PFR now leave out hands where everyone folds to your blind, so both can be higher than before. Playing dates are marked UTC.'],
    ['PokerNow session reports', 'Pair a hand log with its ledger to compare results and track your bankroll. Check your hourly rate and session score. Pro adds decision reviews and comparisons with earlier sessions.'],
    ['From review to practice', 'Find patterns across saved sessions and practice similar decisions in a daily set. Pro adds position and starting hand results, opponent comparisons, weekly reports and study goals.'],
    ['Interactive training', 'Practice decisions from your own sessions or choose from eight exercises. Try the same spot again, compare lines on the river and revisit difficult hands in your mistake bank.'],
    ['Session review', 'Screen the entire session and save the hands you want to keep. Free shows your top five key hands. Pro adds every flagged decision and deeper analysis.'],
    ['Sample sessions', 'Try the exploit solver, compare sessions and replay hands without signing in.'],
    ['A shared workspace', 'Each tool has its own address. Switch between tools, pricing and your hand library while keeping your current setup.'],
    ['More control over your hands', 'Export saved hands, preview shared cards, and hide player names before sharing. Analytics separates cash results from tournament chips.'],
  ]],
  contact: ['Contact', [
    ['Using the tools', 'The help center covers supported file formats, importing hands, interpreting results and managing your subscription.'],
    ['Report a problem', 'Include the tool, browser, device and steps to reproduce the issue. For a public report, remove all player names, hand histories, share links, account details and billing information.'],
  ]],
  privacy: ['Privacy', [
    ['Browser and account data', 'The calculator and solver run in your browser. This device remembers your theme, calculator seat names and basic account preferences. Temporary setup data can stay in the tab while you sign in or manage billing.'],
    ['Sign-in data', 'A username account stores your username, display name and a hash of your password. If you use Google, PokerLab stores the name, email address, picture and account ID from your Google profile. A cookie keeps you signed in for seven days after your last visit.'],
    ['Saved hands', 'When signed in, completed calculator scenarios can save automatically. Session screening runs in your browser. Saving a session stores statistics, starting hand classes and grading details for each playable hand. Only selected replays count toward your library limit. Ranges and solver spots you save are stored too. Imported hands may include player names, actions, stacks and known cards. Import only data you have permission to use.'],
    ['Player profiles', 'Saving a session or player stats stores private names, aliases and account-specific identifiers derived from PokerNow IDs. It also saves the playing date and action counts for each observed hand, including hands you missed. These observations stay separate from saved replays and survive replay deletion. Linked replays hide player names when shared.'],
    ['Training data', 'Your account stores exercise counts, session summaries and review schedules. Free shows your five latest reports and Pro shows all of them. Your account keeps up to 1,000 detailed Free reports and combines older ones into monthly totals. Weekly goals are saved for your account in this browser. The mistake bank uses exercise settings or links to hands in your library. Deleting a replay preserves training history but prevents practice from that replay. A set in progress stays in this tab until you finish it or sign out. Unsaved hands and their bookmarks stay in this tab until you close or replace the import, sign out or reload.'],
    ['Session ledgers', 'PokerLab reads the CSV in your browser. A derived identifier checks for previous imports. Saving a ledger stores your session name, player name, times, totals, units and any link to saved hands. Pro saves other players’ names and results too. You can delete a ledger from Bankroll without deleting saved hands.'],
    ['Sharing', 'Anyone who has a link can view its contents. Hiding names removes them from the shared version. A standard link carries its own hand data and cannot be revoked. You can delete a Pro short link from the Links tab. Copies already made can remain available.'],
    ['Service providers', 'PokerLab uses Vercel for hosting, Neon for database storage and Upstash for rate limiting. To count requests, Upstash keeps your IP address or account ID for up to two hours. Google handles optional Google sign-in. Stripe processes subscription payments. PokerLab stores subscription status and Stripe identifiers.'],
    ['Your controls', 'Use Library to review and delete saved hands or links. Account settings lets you export replays and reports. Archive replays in Sessions to keep your report, or delete a session to remove its report, linked ledger and unique observations.'],
    ['Data & Privacy', 'In Account settings you can unlink a PokerNow ID or reset your player identity. PokerLab forgets the selected IDs and nicknames, and keeps anonymous seat positions for historical statistics. Some older hands, reports and ledgers may still contain names. Reset all poker data deletes your poker history and short links, clears calculator names and your study goal in this browser, and keeps your account, subscription and today’s Free usage count.'],
  ]],
  terms: ['Terms of use', [
    ['Study use', 'PokerLab provides off-table educational tools for Texas Hold’em. Use them in line with the rules of your poker room. Results are estimates and do not guarantee any outcome.'],
    ['Your account', 'Keep your login and recovery code private. Use only hand histories and other content you have permission to upload or share. You are responsible for the links you distribute.'],
    ['Subscriptions', 'Pro renews at the interval selected at checkout until canceled. You can manage your subscription through Stripe from Account settings. Check the billing page for your current period and cancellation details.'],
    ['Storage', 'Plan limits apply to saved hands, ranges, solves and short links. Saving preserves existing replays and favorites. A new calculator hand can replace an older one. Keep a separate copy of your original hand histories.'],
  ]],
};

export function Information({ view, navigate }) {
  const [title, topics] = sections[view] || ['Page not found', []];
  const mail = import.meta.env.VITE_SUPPORT_EMAIL;
  return <main className="reading">
    <h1>{title}</h1>
    {topics.map(([heading, text]) => <section key={heading}><h2>{heading}</h2><p>{text}</p></section>)}
    <div className="action-row">
      {view === 'contact' && <a className="action primary" href={mail ? 'mailto:' + mail : 'https://github.com/arunjo5/PokerLab/issues'}>{mail ? 'Email support' : 'Public issue tracker'} <ArrowRight size={16}/></a>}
      {topics.length ? <RouteLink className="action" to={view === 'help' ? 'contact' : 'help'} navigate={navigate}>{view === 'help' ? 'Contact' : 'Help center'}</RouteLink> :
        <RouteLink className="action" to="home" navigate={navigate}>Go to PokerLab</RouteLink>}
    </div>
  </main>;
}
