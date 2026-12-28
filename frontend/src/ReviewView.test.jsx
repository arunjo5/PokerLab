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

const ok = data => ({ ok: true, status: 200, json: async () => data });
const error = { ok: false, status: 500, json: async () => ({ error: 'Unable to load' }) };
const user = { id: 'reviewer', name: 'Reader', email: 'reader@example.test' };
const row = (n, hero = 0, more = {}) => ({
  id: 'h' + n, name: 'Hand #' + n,
  replay: { ...exampleReplay, hero, ...more },
});
const button = (name, root = screen) => root.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const queue = () => within(screen.getByRole('region', { name: 'Review queue' }));
const details = () => within(screen.getByRole('region', { name: 'Decision breakdown' }));

function stub(rows, { previewLimit = null, patch, extra, plan = 'pro', saved = 0 } = {}) {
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
      return ok({ hands: rows.slice(i, i + 100), nextCursor: i + 100 < rows.length ? String(i + 100) : null, previewLimit });
    }
    if (url === '/api/stats/review' && opts.method === 'PATCH') return patch?.(JSON.parse(opts.body)) || error;
    return extra?.(url, opts) || error;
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

  it('prevents an infinite fetch on repeated pagination cursors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ hands: [row(1)], nextCursor: 'repeat' })));
    await expect(sessionHands('s1')).rejects.toThrow(/finish loading/);
    expect(fetch).toHaveBeenCalledTimes(2);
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

  async function upload(size, anonymous = false) {
    window.history.replaceState(null, '', '/calculator');
    render(<AuthProvider><App/></AuthProvider>);
    fireEvent.click(await screen.findByLabelText('Import hands', { selector: 'button' }));
    const modal = screen.getByRole('dialog', { name: 'Import hand history' });
    const players = [{ seat: 0, id: 'a', name: 'Alex', stack: 100, hand: ['As', 'Ah'] }, { seat: 1, id: 'b', name: 'Sam', stack: 100 }];
    const log = { playerId: anonymous ? null : 'a', hands: Array.from({ length: size }, (_, i) => {
      const ante = i + 1 === size ? 10 : 0;
      return {
        id: 'pn-' + (i + 1), number: String(i + 1), gameType: 'th', dealerSeat: 0, smallBlind: 1, bigBlind: 2, players, ante,
        events: [{ payload: { type: 11, seat: 0 } }, { payload: { type: 10, seat: 1, value: 2 + 2 * ante } }],
      };
    }) };
    const file = new File([JSON.stringify(log)], 'home.json', { type: 'application/json' });
    fireEvent.change(modal.querySelector('input[type="file"]'), { target: { files: [file] } });
    fireEvent.click(await within(modal).findByRole('button', { name: /All hands/ }));
    await screen.findByRole('heading', { name: 'Session review' }, { timeout: 5000 });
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

  it('saves only flagged hands on request, then patches the saved ID and can return to the full session', async () => {
    const rows = [];
    const patch = vi.fn(body => ok(body));
    stub(rows, { plan: 'free', patch, extra: (url, opts) => {
      if (url === '/api/sessions') {
        const body = JSON.parse(opts.body);
        return ok(body.op === 'check' ? { existing: [] } : { ...body.session, hands: 10, complete: true });
      }
      if (url === '/api/players') return ok({ profiles: [] });
      if (url === '/api/observations') return ok({ added: 10, duplicates: 0 });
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
