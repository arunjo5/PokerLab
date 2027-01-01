import { chooseOption } from './testDropdown.js';
import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthContext.jsx';
import App from './App.jsx';
import ReviewView from './ReviewView.jsx';
import { exampleReplay } from './playgroundExample.js';
import { reviewPlayers, screenSession, sessionHands } from './reviewSession.js';
import { convertAllHands } from './pokernowImport.js';
import { analyzeHand } from './sessionStats.js';
import { IMPORT_VERSION } from './saveSession.js';
import { buildReportItems } from './reportData.js';

const ok = data => ({ ok: true, status: 200, json: async () => data });
const error = { ok: false, status: 500, json: async () => ({ error: 'Unable to load' }) };
const user = { id: 'reviewer', name: 'Reader', email: 'reader@example.test' };
const row = (n, hero = 0, more = {}) => ({
  id: 'h' + n, name: 'Hand #' + n,
  replay: { ...exampleReplay, hero, ...more },
});
// Report rows for these hands, as /api/sessions returns them.
const reportFor = rows => buildReportItems(screenSession(rows).hands, null, false).map(item => ({ ...item,
  replayId: rows.find(r => r.handId === item.handId).id,
  session: { id: 's1', label: 'Home game', complete: true, expected: rows.length, importedAt: '2026-10-01T00:00:00.000Z' } }));
const button = (name, root = screen) => root.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const queue = () => within(screen.getByRole('region', { name: 'Review queue' }));
const details = () => within(screen.getByRole('region', { name: 'Decision breakdown' }));

function stub(rows, { previewLimit = null, patch, extra, plan = 'pro', saved = 0, report } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    if (url === '/api/auth/session') return ok({ user });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/billing/status') return ok({ plan, saved, saveCap: plan === 'pro' ? 5000 : 25 });
    if (url.startsWith('/api/searches?')) return ok({ searches: [] });
    if (url === '/api/sessions?list=1') {
      return ok({ sessions: rows.length ? [{ id: rows[0].replay.session?.id || 's1', label: 'Home game', hands: rows.length }] : [] });
    }
    if (url.startsWith('/api/stats/review?session=')) {
      const i = Number(new URL(url, 'http://localhost').searchParams.get('cursor')) || 0;
      return ok({ hands: rows.slice(i, i + 100), nextCursor: i + 100 < rows.length ? String(i + 100) : null, previewLimit,
        ...(report && { sessionHistory: true }) });
    }
    if (url.startsWith('/api/sessions?session=')) return ok({ items: report });
    if (url === '/api/stats/review' && opts.method === 'PATCH') return patch?.(JSON.parse(opts.body)) || error;
    return extra?.(url, opts) || (url === '/api/players' ? ok({ profiles: [] }) : error);
  }));
}

function Harness({ isPro = true, ...props }) {
  const [selection, select] = useState({});
  return <ReviewView account={user.id} isPro={isPro} selection={selection} select={select} {...props}/>;
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/analytics/review');
  vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('Session review', () => {
  it('excludes absent and sitting-out players even when another player shows cards', () => {
    const absent = row(2, null);
    const seats = exampleReplay.setup.seats.map((s, i) => ({ ...s, sittingOut: i === 0 }));
    const result = screenSession([row(1), absent, row(3, 0, { setup: { ...exampleReplay.setup, seats } })]);
    expect(result.absent).toBe(2);
    expect(result.hands.map(r => r.id)).toEqual(['h1']);
    expect(result.ranked.map(r => r.id)).toEqual(['h1']);
  });

  it('keeps anonymous log identities separate through duplicate names and seat changes', () => {
    const players = ['a', 'b'].map((id, seat) => ({ id, seat, stack: 100, name: 'Same' }));
    const hands = convertAllHands([0, 1].map(dealerSeat => ({
      number: String(dealerSeat + 1), players, dealerSeat, smallBlind: 1, bigBlind: 2,
      events: [{ payload: { type: 11, seat: dealerSeat } }, { payload: { type: 10, seat: 1 - dealerSeat, value: 2 } }],
    })), null);
    const { choices } = reviewPlayers(hands);
    expect(choices).toHaveLength(2);
    expect(choices[0].label).not.toBe(choices[1].label);
    expect(screenSession(hands, choices[0].key).hands.map(h => h.hero)).toEqual([0, 1]);
  });

  it('never uses a showdown reveal to assign an absent exporter to the review or stats', async () => {
    const players = [{ id: 'a', seat: 0, name: 'A', stack: 80, hand: ['As','Ac'] },
      { id: 'b', seat: 1, name: 'B', stack: 80 }];
    const hands = convertAllHands([{ number: '1', players, dealerSeat: 0, smallBlind: 1, bigBlind: 2,
      events: [{ payload: { type: 11, seat: 0 } }, { payload: { type: 10, seat: 1, value: 2 } }],
    }], 'missing');
    expect(analyzeHand(hands[0].replay)).toBeNull();
    stub(hands);
    render(<Harness/>);
    await screen.findByText('You weren’t dealt into any hands in this selection.');
    expect(screen.queryByLabelText('Review as')).toBeNull();
  });

  it('shows just the money of an import without a hand for the stats', () => {
    const extras = [400, -250].map((net, i) => ({ handId: 'AF' + i, name: 'All-In or Fold hand #' + i, insight: null,
      stats: { ...analyzeHand(exampleReplay, 0), cents: true, currency: '€', net } }));
    const temporary = { scan: { rows: [], extras, report: screenSession([]) }, session: { id: 'gg', label: 'GG' },
      stored: new Map(), flags: new Map(), remaining: 5, persist: vi.fn() };
    render(<ReviewView account={user.id} isPro selection={{ session: 'gg' }} select={vi.fn()} navigate={vi.fn()} temporary={temporary}/>);
    expect(screen.getByText('Net result +€1.50')).toBeInTheDocument();
    expect(screen.getByText(/^2 hands count toward the net result only/)).toBeInTheDocument();
    expect(button('Save session')).toBeEnabled();
    expect(document.querySelector('.rv-file')).toHaveTextContent(/· 2 hands$/);
    expect(screen.queryByText(/Choose which replays to keep/)).toBeNull();
    click('Close session');
    expect(screen.getByRole('dialog')).toHaveTextContent('2 hands not saved from this review will be cleared from this tab.');
  });

  it('names the money of a unit that has no hand for the stats', () => {
    const rows = [row(1)], extras = [300, 100].map((net, i) => ({ handId: 'O' + i, insight: null,
      stats: { ...analyzeHand(exampleReplay, 0), net, ...(i && { cents: true, currency: '€' }) } }));
    const temporary = { scan: { rows, extras, total: 3, report: screenSession(rows) }, session: { id: 'mix', label: 'Mix' },
      stored: new Map(), flags: new Map(), remaining: 5, persist: vi.fn() };
    render(<ReviewView account={user.id} isPro selection={{ session: 'mix' }} select={vi.fn()} navigate={vi.fn()} temporary={temporary}/>);
    expect(screen.getByText(/^Net result \+€1\.00 from hands in another unit\. 1 hand counts/)).toBeInTheDocument();
    expect(screen.getByText('Hands played').nextSibling).toHaveTextContent('2');
  });

  it('counts every hand of a file that became several sessions', () => {
    const rows = [row(1), row(2)], select = vi.fn();
    const extras = [{ handId: 'AF1', insight: null, stats: { ...analyzeHand(exampleReplay, 0), net: 400 } }];
    const temporary = { scan: { rows, extras, total: 3, report: screenSession(rows), sittings: [{}, {}] }, session: { id: 'gg', label: 'GG' },
      stored: new Map(rows.map(r => [r.id, r])), flags: new Map(), remaining: 5, persist: vi.fn(),
      sync: { added: 0, duplicates: 0 },
      receipt: { complete: true, players: true, session: { id: 'one', label: 'GG · Nov 1, 2026 UTC' }, sessions: [{ id: 'one' }, { id: 'two' }] } };
    const view = temporary => <ReviewView account={user.id} isPro selection={{ session: 'gg' }} select={select} navigate={vi.fn()} temporary={temporary}/>;
    const { rerender } = render(view(temporary));
    const title = document.querySelector('.rv-file');
    expect(screen.getByText('2 sessions saved · 3 hands in reports')).toBeInTheDocument();
    expect(title).toHaveTextContent(/^GG · Date unknown/);
    click('View the last session');
    expect(select).toHaveBeenCalledWith({ saved: true, session: 'two', section: 'report' });
    // one session that an older release named without the zone
    const one = { id: 'one', label: 'Jul 19, 2026, 1:25 AM' };
    rerender(view({ ...temporary, scan: { ...temporary.scan, sittings: null }, receipt: { ...temporary.receipt, session: one, sessions: [one] } }));
    expect(title).toHaveTextContent(/^Jul 19, 2026, 1:25 AM UTC · /);
  });

  it('adds a bomb pot to the money of a saved report and leaves it and a walk out of the rates', async () => {
    const rows = [row(1), row(2)].map((r, i) => ({ ...r, handId: 'deal-' + i }));
    const report = reportFor(rows).map(item => ({ ...item, importVersion: 0, session: { ...item.session, expected: 4 } }));
    const more = (handId, change) => ({ ...report[0], handId, replayId: null, ...change,
      stats: { ...report[0].stats, vpip: false, pfr: false, flop: false, sd: false, wsd: false, ...change.stats } });
    report.push(more('bomb', { name: 'Bomb pot #3', insight: null, stats: { pos: null, net: -500 } }), more('walk', { stats: { pos: 'BB', net: 50 } }));
    stub(rows, { report });
    render(<Harness/>);
    expect(await screen.findByText(/^1 hand counts toward the net result only/)).toBeInTheDocument();
    const net = report.reduce((sum, r) => sum + r.stats.net, 0);
    expect(screen.getByText('Hands played').nextSibling).toHaveTextContent('4');
    expect(screen.getByText('Net result').nextSibling).toHaveTextContent('−' + -net);
    expect(await screen.findByText(/VPIP and PFR leave out hands where everyone folded to your blind/)).toBeInTheDocument();
    expect(screen.getByText('VPIP').parentElement).toHaveTextContent('2 of 2');
    expect(screen.getByText(/^Older import/)).toBeInTheDocument();
    click('Hand review');
    expect(screen.getByText(/^Older import/)).toBeInTheDocument();
  });

  it('names no biggest pot in a saved report of nothing but bomb pots', async () => {
    const rows = [{ ...row(1), handId: 'deal-1' }];
    stub(rows, { report: reportFor(rows).map(item => ({ ...item, insight: null })) });
    render(<Harness/>);
    expect(await screen.findByText(/^1 hand counts toward the net result only/)).toBeInTheDocument();
    expect(screen.getByText('Biggest pot').nextSibling).toHaveTextContent(/^—$/);
  });

  it('waits for a player choice when the import has no owner', async () => {
    stub([row(1, null)], { patch: body => ok(body) });
    render(<Harness/>);
    expect(await screen.findByText('Which player were you?')).toBeInTheDocument();
    expect(screen.queryByText('Hands played')).toBeNull();
    chooseOption(screen.getByLabelText('Review as'), 'name:Reed');
    expect(queue().getByText('Large river call')).toBeInTheDocument();
    expect(screen.getByText('−40')).toBeInTheDocument();
    fireEvent.click(button('Flag Hand #1', queue()));
    await screen.findByRole('button', { name: 'Flagged 1' });
    chooseOption(screen.getByLabelText('Review as'), 'name:Hero');
    expect(button('Flagged 0')).toBeInTheDocument();
    chooseOption(screen.getByLabelText('Review as'), 'name:Reed');
    expect(button('Flagged 1')).toBeInTheDocument();
  });

  it('counts every page once, omits absent seats and limits the queue after ranking the entire session', async () => {
    const rows = Array.from({ length: 350 }, (_, i) => row(i, i < 110 ? null : 0));
    stub(rows, { previewLimit: 5 });
    render(<Harness/>);
    expect(await screen.findByText('Reed · 350 imported')).toBeInTheDocument();
    expect(screen.getByText(/110 hands without this player/)).toBeInTheDocument();
    expect(button('All hands 240')).toBeInTheDocument();
    expect(queue().getAllByRole('listitem')).toHaveLength(5);
    expect(screen.queryByText('Compare EV')).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => url.includes('?session='))).toHaveLength(4);
    click('All hands 240');
    click('Next page');
    expect(screen.getByText('21–40 of 240')).toBeInTheDocument();
    expect(screen.queryByText('Pot before action')).toBeNull();
  });

  it('allows a manual flag on an ordinary hand, separate from favorites, and restores it from the server', async () => {
    const rows = [row(1), row(2, 1)];
    const patch = vi.fn(body => {
      rows[1].replay.reviewFlags = body.flagged ? { 1: true } : {};
      return ok(body);
    });
    stub(rows, { patch });
    render(<Harness/>);
    fireEvent.click(await screen.findByRole('button', { name: 'All hands 2' }));
    fireEvent.click(button('Flag Hand #2', queue()));
    expect(await screen.findByRole('button', { name: 'Flagged 1' })).toBeInTheDocument();
    expect(patch).toHaveBeenCalledWith({ id: 'h2', hero: 1, flagged: true });
    click('Refresh sessions');
    fireEvent.click(await screen.findByRole('button', { name: 'Flagged 1' }));
    expect(queue().getAllByRole('listitem')).toHaveLength(1);
    expect(details().getByRole('heading', { name: 'Hand #2' })).toBeInTheDocument();
    fireEvent.click(button('Flag Hand #2', queue()));
    expect(await screen.findByText(/Use the flag beside/)).toBeInTheDocument();
  });

  it('keeps changed flags while the session report is open', async () => {
    const rows = [1, 2].map(n => ({ ...row(n, 0, n === 1 ? { reviewFlags: { 0: true } } : {}), handId: 'deal-' + n }));
    stub(rows, { patch: body => ok(body), report: reportFor(rows) });
    render(<Harness/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Hand review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'All hands 2' }));
    fireEvent.click(button('Flag Hand #1', queue()));
    await screen.findByRole('button', { name: 'Flagged 0' });
    fireEvent.click(button('Flag Hand #2', queue()));
    await screen.findByRole('button', { name: 'Flagged 1' });
    click('Session report');
    await screen.findByText('2 of 2 hands available to replay');
    click('Hand review');
    expect(button('Flag Hand #1', queue())).toHaveAttribute('aria-pressed', 'false');
    expect(button('Flag Hand #2', queue())).toHaveAttribute('aria-pressed', 'true');
    click('Flagged 1');
    expect(details().getByRole('heading', { name: 'Hand #2' })).toBeInTheDocument();
    expect(details().getByText(/· Flagged \d/)).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([url]) => url.startsWith('/api/stats/review?session='))).toHaveLength(1);
  });

  describe('removing the flag of the open hand', () => {
    let answer;
    async function removeThird() {
      const rows = [1, 2, 3, 4, 5].map(n => row(n, 0, { reviewFlags: { 0: true } }));
      stub(rows, { patch: body => new Promise(resolve => { answer = () => resolve(ok(body)); }) });
      render(<Harness/>);
      fireEvent.click(await screen.findByRole('button', { name: 'Flagged 5' }));
      fireEvent.click(queue().getAllByRole('listitem')[2].querySelector('.rv-row'));
      fireEvent.click(button('Flop bet', details()));
      expect(details().getByRole('heading', { level: 2 })).toHaveTextContent('Hand #3');
      fireEvent.click(button('Flag Hand #3', queue()));
    }
    const settle = () => act(async () => { answer(); });
    const workspace = () => screen.getByRole('region', { name: 'Review queue' }).parentElement;

    it('keeps the hand that was opened before the answer', async () => {
      await removeThird();
      click('Next hand');
      await settle();
      expect(button('Flagged 4')).toBeInTheDocument();
      expect(details().getByRole('heading', { level: 2 })).toHaveTextContent('Hand #4');
      expect(workspace()).toHaveClass('rv-open');
    });

    it('keeps the report open', async () => {
      await removeThird();
      click('Session report');
      await settle();
      expect(button('Session report')).toHaveAttribute('aria-pressed', 'true');
    });

    it('returns to the list at the first flagged hand otherwise', async () => {
      await removeThird();
      expect(workspace()).toHaveClass('rv-open');
      await settle();
      expect(workspace()).not.toHaveClass('rv-open');
      expect(details().getByRole('heading', { level: 2 })).toHaveTextContent('Hand #1');
      expect(button('Flop bet', details())).toHaveAttribute('aria-pressed', 'false');
    });
  });

  it('keeps the focus on the flag while it is saved and sends it once', async () => {
    let answer;
    const patch = vi.fn(body => new Promise(resolve => { answer = () => resolve(ok(body)); }));
    stub([row(1), row(2)], { patch });
    render(<Harness/>);
    fireEvent.click(await screen.findByRole('button', { name: 'All hands 2' }));
    const flag = button('Flag Hand #2', queue());
    flag.focus();
    fireEvent.click(flag);
    expect(flag).toHaveAttribute('aria-disabled', 'true');
    expect(flag).toBeEnabled();
    fireEvent.click(flag);
    expect(patch).toHaveBeenCalledOnce();
    await act(async () => { answer(); });
    expect(flag).toHaveAttribute('aria-pressed', 'true');
    expect(flag).toHaveFocus();
  });

  it('does not grant analysis if the local plan is Free, even with a stale server response', async () => {
    stub([row(1), row(2), row(3), row(4), row(5), row(6)]);
    const navigate = vi.fn();
    render(<Harness isPro={false} navigate={navigate}/>);
    await screen.findByText('5 available on Free');
    expect(queue().getAllByRole('listitem')).toHaveLength(5);
    expect(details().getByText('25.0%')).toBeInTheDocument();
    expect(screen.queryByText('Compare EV')).toBeNull();
    fireEvent.click(button('See Pro', queue()));
    expect(navigate).toHaveBeenCalledWith('plans');
    fireEvent.click(button('Flag Hand #1', queue()));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save');
    expect(button('Flagged 0')).toBeInTheDocument();
  });

  it('keeps finished score checks when an unsaved review is left and opened again', async () => {
    const jobs = [];
    vi.stubGlobal('Worker', class extends EventTarget {
      postMessage({ start, count }) {
        if (count == null) return; // not a score check
        jobs.push(start);
        const send = data => this.onmessage({ data });
        if (!start) send({ type: 'plan', entries: [], totals: [0, 0, 0, 10], unknown: 0, queued: 10 });
        for (let i = start; i < start + count; i++) send({ type: 'check', entry: { index: i, frame: 11, street: 3, points: 100 } });
        send({ type: 'done' });
      }
      terminate() {}
    });
    stub([]);
    const rows = Array.from({ length: 10 }, (_, i) => row(i));
    const temporary = { scan: { rows, total: 10, report: screenSession(rows) }, session: { id: 'open' }, stored: new Map(), flags: new Map() };
    const show = () => render(<ReviewView account={user.id} isPro temporary={temporary}
      selection={{ session: 'open', section: 'report' }} select={() => {}}/>);
    const { unmount } = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze remaining 2' }));
    expect(screen.getByText('10 of 10 decisions graded')).toBeInTheDocument();
    unmount();
    show();
    expect(await screen.findByText('10 of 10 decisions graded')).toBeInTheDocument();
    expect(jobs).toEqual([0, 8]);
  });

  it('keeps units separate when finding the largest pot and selecting a street', async () => {
    const setup = { ...exampleReplay.setup, cents: true, currency: '€' };
    stub([row(1, 0, { setup }), row(2)]);
    const replay = vi.fn();
    render(<Harness onReplay={replay}/>);
    expect(await screen.findByText('−€0.40')).toBeInTheDocument();
    chooseOption(screen.getByLabelText('Results in'), 'chips');
    click(/Biggest pot/);
    expect(details().getByRole('heading', { name: 'Hand #2' })).toBeInTheDocument();
    fireEvent.click(button('Flop bet', details()));
    expect(details().getByRole('img', { name: 'Board Q♠ 7♥ 2♣' })).toBeInTheDocument();
    click('Replay decision');
    expect(replay).toHaveBeenCalledWith(expect.objectContaining({ id: 'h2' }), 4);
    expect(screen.queryByText('Open in solver')).toBeNull();
  });

  it.each([['cash', true, '−$0.80'], ['whole chips', false, '−80']])('leaves replays without a report row out of a saved %s report', async (_, cents, net) => {
    const setup = { ...exampleReplay.setup, cents };
    const rows = [1, 2, 3].map(n => ({ ...row(n, n < 3 ? 0 : null, { setup, ...(n === 3 && { heroAbsent: true }) }), handId: 'deal-' + n }));
    stub(rows, { report: reportFor(rows.slice(0, 2)) });
    render(<Harness/>);
    expect(await screen.findByText('2 of 2 hands available to replay')).toBeInTheDocument();
    expect(screen.getByText('Hands played').nextSibling).toHaveTextContent('2');
    expect(screen.getByText('Net result').nextSibling).toHaveTextContent(net);
    expect(screen.queryByLabelText('Results in')).toBeNull();
    click('Hand review');
    expect(await screen.findByText(/includes all 2 hands/)).toBeInTheDocument();
    expect(screen.getByText('Reed · 3 imported')).toBeInTheDocument();
  });

  it('labels the unit menu of a saved report and names its units', async () => {
    const rows = [true, false].map((cents, i) => ({ ...row(i, 0, { setup: { ...exampleReplay.setup, cents } }), handId: 'deal-' + i }));
    stub(rows, { report: reportFor(rows) });
    render(<Harness/>);
    const menu = await screen.findByRole('combobox', { name: 'Results in' });
    expect(menu).toHaveTextContent('Cash ($)');
    expect(menu.closest('label')).toHaveTextContent('Results in');
    chooseOption(menu, 'chips');
    expect(menu).toHaveTextContent('Chips');
  });

  it('keeps the date fields while the year is being typed', async () => {
    stub([1, 2].map(n => ({ ...row(n), playedAt: '2026-10-1' + n + 'T20:00:00.000Z' })));
    render(<Harness/>);
    chooseOption(await screen.findByLabelText('Playing dates'), 'custom');
    const through = screen.getByLabelText('Through');
    // A date field reports the year 0002 after the first digit of 2026.
    fireEvent.change(through, { target: { value: '0002-10-11' } });
    expect(screen.getByText('No hands match these filters')).toBeInTheDocument();
    expect(screen.getByLabelText('Through')).toBe(through);
    fireEvent.change(through, { target: { value: '2026-10-11' } });
    expect(button('All hands 1')).toBeInTheDocument();
  });

  it('keeps the filters when the result unit changes', async () => {
    stub([row(1, 0, { setup: { ...exampleReplay.setup, cents: true } }), row(2)]);
    render(<Harness/>);
    chooseOption(await screen.findByRole('combobox', { name: 'Table format' }), 'heads-up');
    chooseOption(screen.getByLabelText('Results in'), 'chips');
    expect(button('All hands 1')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Table format' })).toHaveTextContent('Heads-up');
  });

  it('keeps the filters when another player is reviewed', async () => {
    stub([row(1, null), row(2, null)]);
    render(<Harness/>);
    chooseOption(await screen.findByLabelText('Review as'), 'name:Reed');
    chooseOption(screen.getByRole('combobox', { name: 'Table format' }), 'heads-up');
    chooseOption(screen.getByLabelText('Review as'), 'name:Hero');
    expect(screen.getByRole('combobox', { name: 'Table format' })).toHaveTextContent('Heads-up');
  });

  it('labels the playing day as UTC and shows import and flag days in local time', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    stub([{ ...row(1, 0, { reviewFlags: { 0: true }, flaggedAt: { 0: '2026-12-29T01:05:00.000Z' } }),
      playedAt: '2026-12-29T00:10:00.000Z', createdAt: '2026-12-29T01:00:00.000Z' }]);
    render(<Harness/>);
    await screen.findByRole('region', { name: 'Decision breakdown' });
    expect(details().getByText(/^Played/)).toHaveTextContent('Played 2026-12-29 UTC · Imported 12/28/2026 · Flagged 12/28/2026');
  });

  it('ignores an old account response after switching users and retries failed loads', async () => {
    let late;
    const old = new Promise(resolve => { late = resolve; });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(ok({ sessions: [{ id: 'other', hands: 1 }] }))
      .mockReturnValueOnce(old).mockResolvedValueOnce(error).mockResolvedValueOnce(ok({ sessions: [] })));
    const view = render(<Harness/>);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    view.rerender(<Harness account="next"/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('No sessions to review');
    await act(async () => { late(ok({ hands: [row(1)], previewLimit: null })); });
    expect(screen.queryByText('Hands played')).toBeNull();
    expect(screen.getByText('No sessions to review')).toBeInTheDocument();
  });

  it('compares a linked ledger only with the whole saved session', async () => {
    const session = { id: 's1', label: 'Friday', hands: 4, expected: 4, complete: true };
    const items = [2, 2, 3, 3].map((players, i) => ({ handId: 'd' + i, name: 'Hand #' + i, session,
      stats: { players, cents: true, bb: 100, net: -100, pot: 200, agg: 0, calls: 0 } }));
    const ledger = { key: 'a', sessionId: 's1', label: 'Friday', hero: 'Reed', unit: '$', buyIn: 400, buyOut: 0, stack: 0, net: -400 };
    vi.stubGlobal('fetch', vi.fn(async url => url === '/api/sessions?list=1' ? ok({ sessions: [session] }) :
      url.startsWith('/api/stats/review') ? ok({ hands: [], sessionHistory: true, previewLimit: null }) :
      url.startsWith('/api/bankroll') ? ok({ records: [ledger], plan: 'pro' }) : ok({ items })));
    render(<Harness/>);
    expect(await screen.findByText(/The ledger matches/)).toBeVisible();
    chooseOption(screen.getByLabelText('Table format'), 'heads-up');
    expect(screen.getByText(/The ledger covers the whole session/)).toBeVisible();
    expect(await screen.findByText(/Based on the hands that match your filters/)).toBeVisible();
    expect(screen.queryByText(/The ledger (differs|matches)/)).toBeNull();
  });

  it('says when a file starts part way through the game', () => {
    const view = firstHand => <ReviewView account={user.id} isPro select={vi.fn()} selection={{ session: 'new' }} temporary={{
      session: { id: 'new', label: 'home.csv' }, scan: { rows: [row(285)], total: 1, firstHand }, stored: new Map(), flags: new Map(),
    }}/>;
    const { rerender } = render(view(285));
    expect(screen.getByText(/This file starts at hand #285/)).toBeInTheDocument();
    rerender(view(1));
    expect(screen.queryByText(/This file starts at hand/)).toBeNull();
  });

  it('lists saved hands by play date although the pages arrive in the order they were saved', async () => {
    const on = (n, playedAt) => ({ ...row(n), playedAt });
    vi.stubGlobal('fetch', vi.fn(async url => ok(url.includes('cursor=')
      ? { hands: [on(3, '2026-03-01T00:00:00.000Z'), on(4, null)] }
      : { hands: [on(1, null), on(2, '2026-01-01T00:00:00.000Z')], nextCursor: 'h2' })));
    expect((await sessionHands('s1')).rows.map(h => h.id)).toEqual(['h3', 'h2', 'h1', 'h4']);
  });

  it('prevents an infinite fetch on repeated pagination cursors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ hands: [row(1)], nextCursor: 'repeat' })));
    await expect(sessionHands('s1')).rejects.toThrow(/finish loading/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('asks for a new import only while a report still has hands of an older importer', async () => {
    const versions = [0, 0];
    let observationKey;
    const items = () => versions.map((importVersion, i) => ({ handId: 'deal-' + i, name: 'Hand #' + i, importVersion, observationKey,
      stats: analyzeHand({ ...exampleReplay, hero: 0 }), replayId: null, session: { id: 's1', expected: 2, complete: true } }));
    vi.stubGlobal('fetch', vi.fn(async url => url === '/api/sessions?list=1' ? ok({ sessions: [{ id: 's1', label: 'Home game', hands: 2 }] }) :
      url.startsWith('/api/stats/review') ? ok({ hands: [], previewLimit: null, nextCursor: null, sessionHistory: true }) :
        url.startsWith('/api/sessions') ? ok({ items: items(), nextCursor: null }) : error));
    // A PokerStars or GGPoker session keeps its old times and evenings unless it is deleted first.
    const text = render(<Harness/>);
    expect(await screen.findByText(/missing or misread\. Delete this session in Library, then import the original file again\./)).toBeInTheDocument();
    text.unmount();
    observationKey = 'a'.repeat(64);
    const onImport = vi.fn();
    const view = render(<Harness onImport={onImport}/>);
    expect(await screen.findByText(/missing or misread\. Reimport the original log/)).toBeInTheDocument();
    click('Import hand history');
    expect(onImport).toHaveBeenCalledOnce();
    // The next file showed only one of the hands with the known hole cards.
    versions[0] = IMPORT_VERSION;
    view.unmount();
    const partly = render(<Harness/>);
    expect(await screen.findByText(/1 hand not updated.*another player’s log, delete it in Library first/)).toBeInTheDocument();
    expect(screen.queryByText(/Some hands may be missing/)).toBeNull();
    versions[1] = IMPORT_VERSION;
    partly.unmount();
    render(<Harness/>);
    expect(await screen.findByText(/Reimport the original file to add replays/)).toBeInTheDocument();
    expect(screen.queryByText(/Older import/)).toBeNull();
  });
});

describe('Review in the app', () => {
  it('replays the exact decision and returns from both tools to the selected hand', async () => {
    stub([row(1), row(2)]);
    render(<AuthProvider><App/></AuthProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Next hand' }));
    click('Replay decision');
    expect(screen.getByText('Hero bets 20')).toBeInTheDocument();
    fireEvent.click(button('Back', within(screen.getByRole('banner'))));
    await screen.findByRole('heading', { name: 'Hand #2' });
    click('Open in solver');
    expect(screen.getByRole('heading', { name: 'GTO river solver' })).toBeInTheDocument();
    expect(screen.getByText('20 bb')).toBeInTheDocument();
    fireEvent.click(button('Back', within(screen.getByRole('banner'))));
    await screen.findByRole('heading', { name: 'Hand #2' });
    expect(window.location.pathname).toBe('/analytics/review');
  });

  it('opens the report of the history entry that Back returns to', async () => {
    stub([row(1)]);
    const others = fetch;
    const sessions = [{ id: 's1', label: 'Alpha', hands: 1, replays: 1 }, { id: 's2', label: 'Beta', hands: 1, replays: 1 }];
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => url === '/api/sessions?list=1' ? ok({ sessions }) : others(url, opts)));
    window.history.replaceState(null, '', '/library');
    render(<AuthProvider><App/></AuthProvider>);
    const openReport = async name => {
      fireEvent.click(await screen.findByRole('button', { name: 'Sessions' }));
      const item = (await screen.findByRole('heading', { name })).closest('article');
      fireEvent.click(button('Review', within(item)));
      expect(await screen.findByRole('combobox', { name: 'Session' })).toHaveTextContent(name);
    };
    await openReport('Alpha');
    expect(window.history.state.reportId).toBe('s1');
    click('Library');
    await openReport('Beta');
    expect(window.history.state.reportId).toBe('s2');
    // Browsers render between two popstate listeners. By then the entry already holds the wrong id.
    fireEvent(window, new PopStateEvent('popstate', { state: { reportId: 's1' } }));
    expect(await screen.findByRole('combobox', { name: 'Session' })).toHaveTextContent('Alpha');
    expect(window.history.state.reportId).toBe('s1');
  });

  async function upload(size, anonymous = false, { name = 'home.json', ...changes } = {}) {
    window.history.replaceState(null, '', '/calculator');
    render(<AuthProvider><App/></AuthProvider>);
    fireEvent.click(await screen.findByLabelText('Import hands', { selector: 'button' }));
    const modal = screen.getByRole('dialog', { name: 'Import hand history' });
    const players = [{ seat: 0, id: 'a', name: 'Alex', stack: 100, hand: ['As', 'Ah'] }, { seat: 1, id: 'b', name: 'Sam', stack: 100 }];
    const log = { playerId: anonymous ? null : 'a', hands: Array.from({ length: size }, (_, i) => {
      const ante = i + 1 === size ? 10 : 0;
      return {
        id: 'pn-' + (i + 1), number: String(i + 1), gameType: 'th', dealerSeat: 0, smallBlind: 1, bigBlind: 2, players, ante,
        startedAt: '2026-07-19T01:25:00Z',
        events: [{ payload: { type: 11, seat: 0 } }, { payload: { type: 10, seat: 1, value: 2 + 2 * ante } }], ...changes,
      };
    }) };
    const file = new File([JSON.stringify(log)], name, { type: 'application/json' });
    fireEvent.change(modal.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.click(await within(modal).findByRole('button', { name: /All hands/ }));
    await screen.findByRole('heading', { name: 'Session review' });
  }

  it.each([['free', 5], ['pro', 2000]])('screens 2,000 hands on %s without storing or sending them', async (plan, visible) => {
    stub([], { plan });
    await upload(2000);
    const filter = name => button(name, within(screen.getByRole('group', { name: 'Filter hands' })));
    expect(filter('Key hands ' + visible.toLocaleString('en-US'))).toBeInTheDocument();
    expect(filter('All hands 2,000')).toBeInTheDocument();
    expect(screen.getByText('Alex · 2,000 in file')).toBeInTheDocument();
    expect(queue().getAllByText('Premium hand folded')).toHaveLength(Math.min(20, visible));
    expect(details().getByRole('heading', { name: 'Hand #2000' })).toBeInTheDocument();
    fireEvent.click(queue().getByLabelText('Flag Hand #2000', { selector: 'button' }));
    expect(filter('Flagged 1')).toBeInTheDocument();
    fireEvent.click(button('Replay decision', details()));
    expect(screen.queryByRole('button', { name: 'Favorite' })).toBeNull();
    fireEvent.click(button('Back', within(screen.getByRole('banner'))));
    await screen.findByRole('heading', { name: 'Hand #2000' });
    expect(filter('Flagged 1')).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([url, opts]) => url.includes('/stats/review') || opts?.body)).toEqual([]);
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('pn-2000');
    const close = () => fireEvent.click(screen.getByText('Close session', { selector: 'button' }));
    close();
    fireEvent.click(button('Cancel', within(screen.getByRole('dialog'))));
    expect(filter('Flagged 1')).toBeInTheDocument();
    close();
    fireEvent.click(button('Discard unsaved hands', within(screen.getByRole('dialog'))));
    expect(await screen.findByText('No sessions to review')).toBeInTheDocument();
  });

  it('does not say how many hands are in the library before it has checked', async () => {
    stub([]);
    await upload(3);
    const header = document.querySelector('.rv-file');
    expect(header).toHaveTextContent(/· 3 hands$/);
    fireEvent.click(screen.getByText('Close session', { selector: 'button' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('3 hands not saved from this review will be cleared from this tab. Hands already in your library stay.');
  });

  it.each([['home.json', 'home · 2026-07-19 UTC · '], ['poker-now-hands-game-pglAbCdEfGhIjKl.json', 'Jul 19, 2026, 1:25 AM UTC · ']])(
    'shows the playing date of %s once', async (name, start) => {
      stub([]);
      await upload(2, false, { name });
      expect(document.querySelector('.rv-file')).toHaveTextContent(start + '2 hands');
    });

  it('lists the latest hands of an unsaved session first under Recent', async () => {
    stub([]);
    await upload(22);
    click('All hands 22');
    const listed = () => queue().getAllByRole('listitem').map(li => +/#(\d+)/.exec(li.textContent)[1]);
    expect(screen.getByLabelText('Sort hands')).toHaveTextContent('Recent');
    expect(listed().slice(0, 3)).toEqual([22, 21, 20]);
    click('Next page');
    expect(listed()).toEqual([2, 1]);
  });

  it.each([25, 350])('allows screening with %i hands in a Free library and prompts for a missing seat', async saved => {
    stub([], { plan: 'free', saved });
    await upload(35, true);
    const picker = screen.getByLabelText('Review as');
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole('option', { name: /Alex/ }));
    expect(await screen.findByRole('button', { name: 'Key hands 5' })).toBeInTheDocument();
    expect(button('All hands 35')).toBeInTheDocument();
    expect(button('Manage saved hands')).toBeInTheDocument();
    expect(button('Save hand')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save hands' })).toBeNull();
    expect(fetch.mock.calls.some(([url]) => url === '/api/searches/import')).toBe(false);
  });

  // Every hand can be saved. Other routes fail unless they are listed.
  const saving = (others = {}) => ({ extra: (url, opts) => {
    const body = opts.body && JSON.parse(opts.body);
    if (url === '/api/sessions') return ok(body.op === 'check' ? { existing: [] } : { ...body.session, hands: 10, complete: true });
    if (url === '/api/searches/import') return ok({ saved: 10, duplicates: 0, dropped: 0,
      stored: body.items.map(item => ({ handId: item.handId, id: 'db-' + item.handId, duplicate: false })),
      limit: { used: 10, cap: 5000, atCap: false, plan: 'pro' } });
    const answer = others[url.split('?')[0]];
    return answer && ok(answer);
  } });

  it('asks before a review goes away while part of its save is missing', async () => {
    stub([], saving());
    await upload(10);
    click('Save session');
    fireEvent.click(await screen.findByLabelText(/I played as/));
    await screen.findByLabelText(/All my hands/);
    fireEvent.click(button('Save session', within(screen.getByRole('dialog'))));
    expect(await screen.findByRole('alert')).toHaveTextContent('Report saved. Player statistics incomplete.');
    expect(screen.getByText(/10 of 10 hands in library/)).toBeInTheDocument();
    click('Close session');
    const closing = screen.getByRole('dialog', { name: 'Close this review?' });
    expect(closing).toHaveTextContent('Not saved yet: Player statistics. Your saved report will remain available.');
    expect(closing).not.toHaveTextContent('not saved from this review');
    fireEvent.click(button('Cancel', within(closing)));
    click('Import hands');
    const replacing = screen.getByRole('dialog', { name: 'Start a new import?' });
    expect(replacing).toHaveTextContent('Not saved yet: Player statistics.');
    expect(replacing).not.toHaveTextContent('Unsaved hands');
    fireEvent.click(button('Cancel', within(replacing)));
    expect(button('Retry save')).toBeInTheDocument();
    click('Close session');
    click('Close anyway');
    expect(await screen.findByText('No sessions to review')).toBeInTheDocument();
  });

  it('asks before an unsaved game of nothing but bomb pots is replaced', async () => {
    stub([]);
    await upload(2, false, { bombPot: true, ante: 0, events: [{ type: 1, seat: 0, value: 2 }, { type: 7, seat: 1, value: 2 },
      { type: 10, seat: 1, value: 4 }].map(payload => ({ payload })) });
    expect(screen.getByText(/^Net result −/)).toBeInTheDocument();
    click('Import hands');
    expect(screen.getByRole('dialog', { name: 'Start a new import?' })).toHaveTextContent('Unsaved hands and flags will be lost.');
  });

  it('asks before a saved import that a practice set still uses is replaced or closed', async () => {
    stub([], saving({ '/api/training': { history: [], bank: [], plan: 'pro', remaining: null },
      '/api/players': { profiles: [] }, '/api/observations': { added: 10, duplicates: 0 } }));
    await upload(10);
    click('Practice session');
    fireEvent.click(await screen.findByRole('button', { name: 'Start practice' }));
    await screen.findByText('Submit answer');
    click('Analytics');
    fireEvent.click(screen.getByText('Review', { selector: '.analytics-nav a' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save session' }));
    fireEvent.click(await screen.findByLabelText(/I played as/));
    await screen.findByLabelText(/All my hands/);
    fireEvent.click(button('Save session', within(screen.getByRole('dialog'))));
    await screen.findByText(/^Session saved/);
    for (const [action, title] of [['Close session', 'Close this review?'], ['Import hands', 'Start a new import?']]) {
      click(action);
      const dialog = screen.getByRole('dialog', { name: title });
      expect(dialog).toHaveTextContent('Your current practice set will end.');
      expect(dialog).not.toHaveTextContent(/not saved|unsaved hands/i);
      fireEvent.click(button('Cancel', within(dialog)));
    }
    click('Training');
    expect(await screen.findByText('Submit answer')).toBeVisible();
  });

  it('saves only flagged hands on request, then patches the saved ID and can return to the full session', async () => {
    const rows = [];
    const patch = vi.fn(body => ok(body));
    stub(rows, { plan: 'free', patch, extra: (url, opts) => {
      if (url === '/api/sessions') {
        const body = JSON.parse(opts.body);
        return ok(body.op === 'check' ? { existing: [] } : { ...body.session, hands: 10, complete: true });
      }
      if (url === '/api/players') return ok({ profiles: [] });
      if (url.startsWith('/api/observations')) return ok({ added: 10, duplicates: 0 });
      if (url !== '/api/searches/import') return error;
      const { items } = JSON.parse(opts.body);
      rows.push(...items.map(item => ({ ...item, id: 'db-' + item.handId })));
      return ok({ saved: items.length, duplicates: 0, dropped: 0,
        stored: items.map(item => ({ handId: item.handId, id: 'db-' + item.handId, duplicate: false })),
        limit: { used: rows.length, cap: 25, atCap: false, plan: 'free' } });
    } });
    await upload(10);
    fireEvent.click(button('Flag Hand #10', queue()));
    expect(patch).not.toHaveBeenCalled();
    click('Save session');
    fireEvent.click(await screen.findByLabelText(/I played as/));
    fireEvent.click(await screen.findByRole('button', { name: /Choose hands/ }));
    click('Select flagged');
    click('Add 1 replay');
    fireEvent.click(button('Save session', within(screen.getByRole('dialog'))));
    await screen.findByText('In library');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ handId: 'pn-10', replay: { reviewFlags: { 0: true } } });
    fireEvent.click(button('Flag Hand #10', queue()));
    await screen.findByRole('button', { name: 'Flagged 0' });
    expect(patch).toHaveBeenCalledWith({ id: 'db-pn-10', hero: 0, flagged: false });
    click('Saved sessions');
    await screen.findByRole('button', { name: 'Key hands 1' });
    expect(fetch.mock.calls.some(([url]) => url.endsWith('?session=' + rows[0].replay.session.id))).toBe(true);
    click('Return to current review');
    expect(button('All hands 10')).toBeInTheDocument();
  });
});
