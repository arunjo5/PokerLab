import { useState } from 'react';
import { chooseOption } from './testDropdown.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Bankroll } from './Bankroll.jsx';
import { LedgerTotals, SaveLedger } from './LedgerPanel.jsx';
import BankrollView from './BankrollView.jsx';
import {
  bankrollSummary, formatAmount, formatDuration, orderedLedgers, periodResults, playDay, sharedTables,
} from './bankroll.js';

function game(day, net, changes = {}) {
  return {
    key: day, label: 'Game ' + day, hero: 'Sam', unit: '$', opponents: [{ name: 'Lee', net: -net }],
    start: day + 'T10:00:00Z', end: day + 'T11:00:00Z', minutes: 60,
    buyIn: 10000, buyOut: 10000 + net, stack: 0, net,
    ...changes,
  };
}

const games = [
  game('2026-04-08', 3000, { sessionId: 'april' }),
  game('2026-04-12', -1500),
  game('2026-04-15', 300, { end: '2026-04-15T13:00:00Z', minutes: 180, hero: 'Jo' }),
  game('2026-03-30', 400),
  game('2026-01-12', -320, { unit: 'chips' }),
];
const open = { onOpen: vi.fn(), onDelete: vi.fn(), onImport: vi.fn(), onUpgrade: vi.fn() };
const pick = (name, value) => chooseOption(screen.getByRole('combobox', { name }), value);

describe('Ledger calculations', () => {
  it('weights hourly by actual table time and computes drops from the historical peak', () => {
    const rows = orderedLedgers(games, '$');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe(games[3]);
    const total = bankrollSummary(rows);
    expect(total).toMatchObject({ count: 4, wins: 3, net: 2200, timedCount: 4, maxDrop: 1500,
      currentDrop: 1200, minutes: 360, buyIn: 40000, buyOut: 42200 });
    expect(total.hourly).toBeCloseTo(2200 / 6);
    expect(total.series.map(r => r.total)).toEqual([400, 3400, 1900, 2200]);
    expect(total.series.map(r => r.drop)).toEqual([0, 0, -1500, -1200]);
    expect(bankrollSummary(orderedLedgers(games, 'chips')).maxDrop).toBe(320);
  });

  it('keeps missing dates off the calendar, uses only timed net for hourly and counts chips left at the table', () => {
    const missing = game('2026-02-01', -999, { minutes: null, start: null, end: null, createdAt: '2026-04-12T00:00:00Z' });
    const ongoing = game('2026-04-06', 999, { stack: 10999, buyOut: 0, end: null });
    const sliced = game('2026-04-08', 1100, { end: null, minutes: null });
    const rows = orderedLedgers([missing, ongoing, sliced, games[0]], '$');
    const total = bankrollSummary(rows);
    expect(total).toMatchObject({ hourly: 3000, net: 4100, timedCount: 1, count: 4, wins: 3, buyIn: 40000, buyOut: 44100 });
    expect(total.series).toHaveLength(3);
    expect([...total.days]).toEqual([['2026-04-06', { count: 1, net: 999 }], ['2026-04-08', { count: 2, net: 4100 }]]);
    expect(sharedTables([ongoing]).players).toEqual([{ name: 'Lee', sessions: 1, net: -999, heroNet: 999 }]);
    expect(periodResults(rows, 'undated').current).toEqual([missing]);
    expect(bankrollSummary([missing])).toMatchObject({ hourly: null, maxDrop: null });
    expect(playDay(game('2026-05-04', 500, { start: '2026-05-04T23:03:00-07:00' }))).toBe('2026-05-05');
  });

  it('compares consecutive UTC months and rolling periods across year boundaries', () => {
    const rows = ['2025-12-24', '2025-12-25', '2025-12-31', '2026-01-01', '2026-01-07', '2026-01-08'].map(s => game(s, 1));
    const current = periodResults(rows, '2026-01');
    expect(current.current).toEqual(rows.slice(3));
    expect(current.previous).toEqual(rows.slice(0, 3));
    const week = periodResults(rows, '7', Date.parse('2026-01-07T20:30:00Z'));
    expect(week.current).toEqual(rows.slice(3, 5));
    expect(week.previous).toEqual(rows.slice(1, 3));
    expect(periodResults(rows, { from: '2026-01-01', through: '2026-01-07' })).toMatchObject({
      current: week.current, previous: week.previous, priorDates: ['2025-12-25', '2025-12-31'],
    });
    expect(periodResults(rows, '2026')).toMatchObject({ current: rows.slice(3), previous: rows.slice(0, 3) });
  });

  it('distinguishes full table results from the hero share and omits repeated display names', () => {
    const extra = game('2026-04-10', -600, { opponents: [
      { name: 'Lee', net: 50 }, { name: 'Bob', net: 450 }, { name: 'Bob', net: 100 },
    ] });
    expect(sharedTables([games[0], extra])).toEqual({
      ambiguous: true, players: [{ name: 'Lee', sessions: 2, net: -2950, heroNet: 2400 }],
    });
  });

  it('books every session in exactly one day, month, year and rolling period', () => {
    // Two years with a session in the first and in the last moment of every day.
    const day = 86400000, first = Date.UTC(2025, 0, 1), iso = time => new Date(time).toISOString();
    const rows = Array.from({ length: 730 }, (_, i) => [first + i * day, first + (i + 1) * day - 1]).flat()
      .map((time, i) => game(iso(time), i, { start: iso(time), end: iso(time + 60000) }));
    const undated = game('?', 5, { start: null, end: null });
    const pool = [undated, ...rows], keys = list => list.map(row => row.key);
    const months = Array.from({ length: 24 }, (_, i) => iso(Date.UTC(2025, i, 1)).slice(0, 7));
    const inMonth = months.map(month => periodResults(pool, month));
    expect(keys(inMonth.flatMap(p => p.current))).toEqual(keys(rows));
    inMonth.slice(1).forEach((p, i) => expect(p.previous).toEqual(inMonth[i].current));
    expect(keys(['2025', '2026'].flatMap(year => periodResults(pool, year).current))).toEqual(keys(rows));
    const noon = Date.UTC(2026, 11, 31, 12);
    for (const days of [7, 30, 90]) {
      const { current, previous } = periodResults(pool, String(days), noon);
      expect(keys([...previous, ...current])).toEqual(keys(rows.slice(-4 * days)));
      expect(current).toHaveLength(2 * days);
      const custom = periodResults(pool, { from: iso(noon - (days - 1) * day).slice(0, 10), through: '2026-12-31' });
      expect(custom).toMatchObject({ current, previous });
    }
    expect(periodResults(pool, { from: '', through: '2026-12-31' }).current).toEqual(rows);
    expect(periodResults(pool, { from: '2026-12-31', through: '' }).current).toEqual(rows.slice(-2));
    expect(periodResults(pool, { from: '2026-04-10', through: '2026-04-01' }).previous).toBeUndefined();
    expect(periodResults(pool, 'undated').current).toEqual([undated]);
  });

  it('gives the same order, dates and rates whatever order the sessions arrive in', () => {
    const april = (key, net, changes) => game('2026-04-10', net, { key, ...changes });
    const rows = [
      game('2026-04-09', 100, { key: 'z' }), april('b', 600), april('c', 200, { minutes: null }),
      april('a', 300, { end: '2026-04-10T12:00:00Z', minutes: 120, opponents: [{ name: 'Zoe', net: -100 }, { name: 'Ann', net: -200 }] }),
      april('d', 0, { start: '2026-04-10T10:30:00Z', end: '2026-04-10T10:45:00Z', minutes: null }),
      // Only the end is known, and an opponent has the user's own name.
      game('2026-04-12', 50, { key: 'y', start: null, minutes: null, opponents: [{ name: 'Lee', net: -70 }, { name: 'Sam', net: 20 }] }),
    ];
    for (const list of [rows, [...rows].reverse()]) {
      const sorted = orderedLedgers([...list, game('2026-04-10', 9, { unit: 'chips' })], '$');
      expect(sorted.map(row => row.key)).toEqual(['z', 'b', 'c', 'a', 'd', 'y']);
      const { net, minutes, hourly, days } = bankrollSummary(sorted);
      expect({ net, minutes, hourly }).toEqual({ net: 1250, minutes: 240, hourly: 250 });
      expect(Array.from(days, ([date, day]) => [date, day.count, day.net])).toEqual([['2026-04-09', 1, 100], ['2026-04-10', 4, 1100], ['2026-04-12', 1, 50]]);
      const { players, ambiguous } = sharedTables(sorted);
      expect(players.map(p => [p.name, p.sessions, p.net, p.heroNet])).toEqual([['Lee', 5, -970, 950], ['Ann', 1, -200, 300], ['Zoe', 1, -100, 300]]);
      expect(ambiguous).toBe(true);
    }
  });

  it('formats amounts and fractional times without negative zero or fabricated data', () => {
    expect(formatAmount(204500, '€', false)).toBe('€2,045.00');
    expect(formatAmount(-3050, 'chips')).toBe('−3,050');
    expect(formatAmount(-0.3, '$')).toBe('$0.00');
    expect(formatAmount(null, '$')).toBe('—');
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(0.5)).toBe('<1m');
    expect(formatDuration(119.9)).toBe('2h');
    expect(formatDuration(81)).toBe('1h 21m');
  });
});

describe('Bankroll dashboard', () => {
  it('prints the playing date once when the session is named by it', () => {
    const rows = [game('2026-04-15', 300, { label: 'Apr 15, 2026, 10:05 AM' }), game('2026-04-16', 100, { label: 'friday' })];
    render(<Bankroll records={rows} pro {...open}/>);
    const list = [...document.querySelectorAll('.bk-history summary > span')].map(el => [...el.children].map(c => c.textContent));
    expect(list).toEqual([['friday', 'Apr 16, 2026 UTC · Sam'], ['Apr 15, 2026, 10:05 AM UTC', 'Sam']]);
  });

  it('says that playing dates are UTC', () => {
    render(<Bankroll {...open} records={games} pro={false}/>);
    expect(screen.getByText('Apr 15, 2026 UTC · Jo')).toBeVisible();
    expect(screen.getByText('Apr 15, 2026 UTC · +$3.00 this session')).toBeVisible();
  });

  it('filters without adding chips to cash and restricts advanced views to Pro', () => {
    const { rerender } = render(<Bankroll {...open} records={games} pro/>);
    expect(within(screen.getByLabelText('Ledger totals')).getByText('Net result').nextElementSibling).toHaveTextContent('+$22.00');
    expect(screen.getByText('+$3.67')).toBeVisible();
    pick('Report period', '2026-04');
    expect(screen.getByText('+$14.00 vs. previous month')).toBeVisible();
    expect(screen.getByText('−$0.40 vs. previous month')).toBeVisible();
    pick('Your player name', 'Jo');
    expect(within(screen.getByLabelText('Ledger totals')).getByText('Hourly').nextElementSibling).toHaveTextContent('+$1.00');
    rerender(<Bankroll {...open} records={games} pro={false}/>);
    expect(within(screen.getByLabelText('Ledger totals')).getByText('Net result').nextElementSibling).toHaveTextContent('+$22.00');
    expect(within(screen.getByLabelText('Ledger totals')).getByText('Hourly').nextElementSibling).toHaveTextContent('+$3.67');
    for (const name of ['Calendar', 'Shared tables', 'Max drawdown']) expect(screen.queryByText(name)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See Pro' }));
    expect(open.onUpgrade).toHaveBeenCalledOnce();
    pick('Results unit', 'chips');
    expect(screen.queryByText('+$22.00')).toBeNull();
    expect(screen.getAllByText('−320').length).toBeGreaterThan(0);
  });

  it('opens on the unit with the most sessions and prefers cash on a tie', () => {
    const records = ['chips', '€', '€'].map((unit, i) => game('2026-04-0' + (i + 1), 100, { key: i ? 'b00' + i : 'a000', unit }));
    const { unmount } = render(<Bankroll {...open} records={records}/>);
    expect(screen.getByRole('combobox', { name: 'Results unit' })).toHaveTextContent('Cash (€)');
    unmount();
    render(<Bankroll {...open} records={records.slice(0, 2)}/>);
    expect(screen.getByRole('combobox', { name: 'Results unit' })).toHaveTextContent('Cash (€)');
  });

  it('compares custom dates and resets the calendar, history, and selected day together', () => {
    render(<Bankroll {...open} records={[...games, game('2025-04-04', 1000), game('?', 1600, { start: null, end: null })]} pro/>);
    const net = () => within(screen.getByLabelText('Ledger totals')).getByText('Net result').nextElementSibling;
    pick('Report period', '2026');
    expect(net()).toHaveTextContent('+$22.00');
    expect(screen.getByText('+$12.00 vs. previous year')).toBeVisible();
    pick('Report period', 'custom');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-04-10' } });
    fireEvent.change(screen.getByLabelText('Through'), { target: { value: '2026-04-15' } });
    expect(net()).toHaveTextContent('−$12.00');
    expect(screen.getByText('−$42.00 vs. prior period')).toBeVisible();
    expect(screen.getByText(/Prior period Apr 4, 2026 – Apr 9, 2026/)).toBeVisible();
    expect(screen.queryByText('Game 2026-04-08')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Apr 15, 2026, 1 session/ }));
    expect(screen.queryByText('Game 2026-04-12')).toBeNull();
    fireEvent.change(screen.getByLabelText('Through'), { target: { value: '2026-04-09' } });
    expect(screen.getByRole('alert')).toHaveTextContent('end date');
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(net()).toHaveTextContent('+$48.00');
    expect(screen.getByText('Game 2026-04-12')).toBeVisible();
  });

  it('inspects the net chart, selects a day, reviews a linked session and requests deletion', () => {
    render(<Bankroll {...open} records={games} pro/>);
    const slider = screen.getByRole('slider', { name: 'Cumulative result by session' });
    fireEvent.change(slider, { target: { value: '2' } });
    expect(slider.getAttribute('aria-valuetext')).toContain('+$34.00');
    fireEvent.click(screen.getByRole('button', { name: 'Show drawdown' }));
    expect(slider.getAttribute('aria-valuetext')).toContain('Drawdown $0.00');
    fireEvent.click(screen.getByRole('button', { name: /Apr 8, 2026, 1 session/ }));
    expect(screen.queryByText('Game 2026-04-12')).toBeNull();
    fireEvent.click(screen.getByText('Game 2026-04-08'));
    fireEvent.click(screen.getByText('Review hands'));
    expect(open.onOpen).toHaveBeenCalledWith(games[0]);
    fireEvent.click(screen.getByText('Delete ledger'));
    expect(open.onDelete).toHaveBeenCalledWith(games[0]);
    fireEvent.click(screen.getByText('Clear day'));
    expect(screen.getByText('Game 2026-04-12')).toBeVisible();
    pick('Calendar month', '2026-03');
    expect(screen.getByRole('button', { name: /Mar 30, 2026, 1 session/ })).toBeVisible();
  });

  it('calls the time a seat was held table time', () => {
    const record = game('2026-04-08', 2000, { end: '2026-04-08T20:00:00Z', minutes: 600 });
    render(<><LedgerTotals ledger={record}/><Bankroll {...open} records={[record]} pro/></>);
    expect(screen.getAllByText('Table time').map(label => label.nextElementSibling.textContent)).toEqual(['10h', '10h']);
    expect(screen.queryByText(/^(Time played|Played)$/)).toBeNull();
    expect(screen.getByText(/even after your last hand/)).toBeInTheDocument();
  });

  it('counts a ledger with chips left at the table and says so', () => {
    const record = game('2026-04-08', 210, { buyOut: 0, stack: 10210, end: null });
    render(<Bankroll {...open} records={[record]} pro/>);
    expect(screen.getByText(/1 session with chips still at the table/)).toBeVisible();
    const totals = within(screen.getByLabelText('Ledger totals'));
    expect(totals.getByText('Net result').nextElementSibling).toHaveTextContent('+$2.10');
    expect(totals.getByText('Cashed out $102.10')).toBeVisible();
    expect(screen.getByText('Shared tables')).toBeVisible();
    expect(screen.getByText('Apr 8, 2026 UTC · Sam · Chips at table')).toBeVisible();
    fireEvent.click(screen.getByText(record.label));
    expect(screen.getByText('Delete ledger')).toBeVisible();
  });

  it('explains a ledger with chips left at the table in its preview', () => {
    render(<LedgerTotals ledger={game('2026-04-08', 210, { buyOut: 0, stack: 10210, end: null, minutes: null })}/>);
    expect(screen.getByText(/Chips still at the table count toward your result/)).toBeVisible();
    expect(screen.getByText(/no complete table time/)).toBeVisible();
    expect(screen.queryByText(/open until/)).toBeNull();
  });

  it('shows both dates of a table that was used again a week later', () => {
    const record = game('2026-04-28', 20000, { end: '2026-05-05T23:00:00.000Z', minutes: 360 });
    render(<><LedgerTotals ledger={record}/><Bankroll {...open} records={[record, games[0]]} pro/></>);
    expect(screen.getByText('Apr 28, 2026 – May 5, 2026 UTC · Sam')).toBeVisible();
    expect(screen.getByText('Apr 8, 2026 UTC · Sam')).toBeVisible();
    expect(screen.getByText(/open until May 5, 2026. Bankroll counts the whole result on Apr 28, 2026/)).toBeVisible();
  });

  it('finds opponents, changes pages and handles empty accounts', () => {
    const record = game('2026-04-08', -1200, { opponents: Array.from({ length: 12 }, (_, i) => ({ name: 'Player ' + i, net: 100 })) });
    const { rerender } = render(<Bankroll {...open} records={[record]} pro/>);
    expect(screen.getByText(/as of the saved ledger.*Import a ledger again after you rename or merge a player, or if the game went on/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Next players' }));
    expect(within(screen.getByRole('table')).getByText('Player 9')).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'er 3' } });
    expect(within(screen.getByRole('table')).getByText('Player 3')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Next players' })).toBeNull();
    rerender(<Bankroll {...open} records={[]} pro/>);
    fireEvent.click(screen.getByRole('button', { name: 'Choose files' }));
    expect(open.onImport).toHaveBeenCalledOnce();
  });
});

describe('Ledger of a game saved before two IDs were linked', () => {
  const [a, b] = ['a', 'b'].map(c => c.repeat(64));
  const laptop = { ...game('2026-04-08', -3000), key: a, sessionId: 'april', updatedAt: '2026-04-08T13:00:00.000Z' };
  const phone = { ...game('2026-04-08', 10000), key: b, updatedAt: '2026-04-08T14:00:00.000Z' };
  const draft = { ...game('2026-04-08', 7000), key: b, aliases: [a], label: 'PokerNow' };
  it.each([[[laptop], /Already saved as Game 2026-04-08 \(−\$30.00\)/, []],
    [[phone, laptop], /\(−\$30.00\) and Game 2026-04-08 \(\+\$100.00\)/, [{ key: b, version: phone.updatedAt }]]],
  )('replaces the earlier entries instead of adding to them', async (records, note, removed) => {
    const writes = [];
    const ok = body => ({ ok: true, json: async () => body });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, { method, body } = {}) => {
      if (method) writes.push([method, JSON.parse(body)]);
      return ok({ records, sessions: [], items: [], plan: 'pro', saved: true, deleted: true });
    });
    const clearDraft = vi.fn();
    try {
      render(<BankrollView pro draft={draft} clearDraft={clearDraft}/>);
      expect(await screen.findByText(/Already saved as/)).toHaveTextContent(note);
      fireEvent.click(screen.getByText('Update bankroll entry'));
      await waitFor(() => expect(clearDraft).toHaveBeenCalled());
      expect(writes[0]).toMatchObject(['POST', { version: laptop.updatedAt, record: { key: a, net: 7000, sessionId: 'april' } }]);
      expect(writes.slice(1)).toEqual(removed.map(entry => ['DELETE', entry]));
    } finally {
      fetch.mockRestore();
    }
  });
});

describe('Bankroll ledger removal', () => {
  it('requires confirmation, retains the dialog on failure and deletes only the displayed version', async () => {
    const record = { ...games[0], updatedAt: '2026-04-08T13:00:00Z' };
    const writes = [];
    const ok = body => ({ ok: true, json: async () => body });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
      if (url.startsWith('/api/stats/review')) return ok({ sessions: [] });
      if (url !== '/api/bankroll') throw new Error('Unexpected request');
      if (options.method === 'DELETE') {
        writes.push(JSON.parse(options.body));
        return ok({ deleted: writes.length > 1 });
      }
      return ok({ records: writes.length > 1 ? [] : [record], plan: 'pro' });
    });
    try {
      render(<BankrollView pro/>);
      fireEvent.click(await screen.findByText(record.label));
      fireEvent.click(screen.getByText('Delete ledger'));
      expect(within(screen.getByRole('dialog')).getByText('Cancel')).toHaveFocus();
      fireEvent.click(screen.getByText('Cancel'));
      expect(writes).toEqual([]);
      fireEvent.click(screen.getByText('Delete ledger'));
      fireEvent.click(screen.getByText('Remove ledger'));
      expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t confirm removal.');
      fireEvent.click(screen.getByText('Remove ledger'));
      expect(await screen.findByText('Ledger removed.')).toBeVisible();
      expect(writes).toEqual(Array(2).fill({ key: record.key, version: record.updatedAt }));
    } finally {
      fetch.mockRestore();
    }
  });
});

const ok = body => ({ ok: true, status: 200, json: async () => body });
const fail = (status, error) => ({ ok: false, status, json: async () => ({ error }) });
const menu = name => screen.getByRole('combobox', { name });

describe('Bankroll page', () => {
  afterEach(() => vi.unstubAllGlobals());
  // Each answer is used once, the last one again and again.
  function serve({ ledgers, sessions = [], writes = [] }) {
    const next = list => list.length > 1 ? list.shift() : list[0];
    vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
      if (url.startsWith('/api/sessions')) return ok({ sessions });
      return options.method ? next(writes) : next(ledgers);
    }));
  }
  const posted = () => fetch.mock.calls.filter(([, options]) => options?.method === 'POST').map(([, options]) => JSON.parse(options.body));
  const list = (...records) => ok({ records, plan: 'pro' });
  const draft = { ...games[0], key: 'draft', label: 'PokerNow', sessionId: undefined };
  const sessions = ['One', 'Two'].map((label, i) => ({ id: 's' + (i + 1), label, hands: 40, complete: true }));

  it('goes by the plan in the answer when the tab takes a Pro account for Free', async () => {
    serve({ ledgers: [list()], writes: [ok({ saved: true })] });
    render(<BankrollView draft={{ ...draft, opponents: [{ name: 'Lee', net: -300 }] }} clearDraft={vi.fn()}/>);
    fireEvent.click(await screen.findByText('Save to bankroll'));
    await waitFor(() => expect(posted()).toMatchObject([{ record: { opponents: [{ name: 'Lee', net: -300 }] } }]));
  });

  it('keeps the filters during a reload, a failed reload and a removal', async () => {
    const records = [game('2026-03-10', 100), game('2026-04-10', 200), game('2026-04-11', 400, { hero: 'Jo' }), game('2026-04-12', 800)];
    serve({ ledgers: [list(...records), list(...records), fail(500, 'Try later'), new Promise(() => {})], writes: [ok({ deleted: true })] });
    render(<BankrollView pro/>);
    await screen.findByText('Session history');
    pick('Your player name', 'Sam');
    pick('Report period', '2026-04');
    const kept = () => {
      expect(menu('Your player name')).toHaveTextContent('Sam');
      expect(menu('Report period')).toHaveTextContent('April 2026');
    };
    fireEvent.click(screen.getByRole('button', { name: 'Refresh bankroll' }));
    expect(screen.getByText('Loading sessions…')).toBeVisible();
    kept();
    await waitFor(() => expect(screen.queryByText('Loading sessions…')).toBeNull());
    kept();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh bankroll' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try later');
    kept();
    fireEvent.click(screen.getByText('Game 2026-04-12'));
    fireEvent.click(within(screen.getByText('Game 2026-04-12').closest('details')).getByText('Delete ledger'));
    fireEvent.click(screen.getByText('Remove ledger'));
    expect(await screen.findByText('Ledger removed.')).toBeVisible();
    expect(screen.queryByText('Game 2026-04-12')).toBeNull();
    kept();
  });

  it('stays on its unit when another one gets more sessions', async () => {
    const records = [game('2026-03-10', 100), game('2026-04-10', 200), ...['1', '2'].map(n => game('2026-05-0' + n, 5, { unit: 'chips' }))];
    serve({ ledgers: [list(...records), list(...records.slice(1))], writes: [ok({ deleted: true })] });
    render(<BankrollView pro/>);
    await screen.findByText('Session history');
    expect(menu('Results unit')).toHaveTextContent('Cash ($)');
    pick('Report period', '2026');
    fireEvent.click(screen.getByText('Game 2026-03-10'));
    fireEvent.click(within(screen.getByText('Game 2026-03-10').closest('details')).getByText('Delete ledger'));
    fireEvent.click(screen.getByText('Remove ledger'));
    await screen.findByText('Ledger removed.');
    await waitFor(() => expect(screen.queryByText('Loading sessions…')).toBeNull());
    expect(menu('Results unit')).toHaveTextContent('Cash ($)');
    expect(menu('Report period')).toHaveTextContent('2026');
  });

  it('names the old and the new unit when an update changes it', async () => {
    const saved = { ...draft, label: 'Friday', updatedAt: '2026-04-09T00:00:00.000Z' };
    const note = async (...records) => {
      serve({ ledgers: [list(...records)] });
      const { unmount } = render(<BankrollView pro draft={{ ...draft, aliases: ['earlier'] }} clearDraft={vi.fn()}/>);
      const text = (await screen.findByText(/^Already saved as/)).textContent;
      unmount();
      return text;
    };
    expect(await note(saved)).toBe('Already saved as Friday (+$30.00). Updating replaces this result.');
    expect(await note({ ...saved, unit: '€' })).toBe('Already saved as Friday (+€30.00). Updating replaces this result.' +
      ' This changes the unit from Cash (€) to Cash ($).');
    expect(await note(saved, { ...saved, key: 'earlier', unit: 'chips' })).toMatch(/replaces these results\. This changes the unit from Chips to Cash \(\$\)\.$/);
  });

  it('does not show the empty page while the first saved ledger is loading', async () => {
    serve({ ledgers: [list(), new Promise(() => {})], writes: [ok({ saved: true })] });
    function Page() {
      const [current, set] = useState(draft);
      return <BankrollView pro draft={current} clearDraft={() => set(null)}/>;
    }
    render(<Page/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Save to bankroll' }));
    expect(await screen.findByText('Loading sessions…')).toBeVisible();
    expect(screen.queryByText('Start with a PokerNow ledger')).toBeNull();
  });

  it('keeps the typed name and link after a failed save and a failed reload', async () => {
    serve({ ledgers: [list(), fail(500, 'Try later'), list()], sessions, writes: [fail(409, 'Changed'), ok({ saved: true })] });
    render(<BankrollView pro draft={draft} clearDraft={vi.fn()}/>);
    const name = await screen.findByLabelText('Session name');
    const kept = () => {
      expect(name).toHaveValue('Friday');
      expect(menu('Link to saved hands')).toHaveTextContent('Two');
    };
    fireEvent.change(name, { target: { value: 'Friday' } });
    pick('Link to saved hands', 's2');
    fireEvent.click(screen.getByRole('button', { name: 'Save to bankroll' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Changed');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    kept();
    expect(screen.queryByText('Changed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save to bankroll' })).toBeDisabled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Try later');
    kept();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save to bankroll' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save to bankroll' }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1].record).toMatchObject({ label: 'Friday', sessionId: 's2' });
  });

  it('takes untouched fields from an entry that was saved meanwhile', async () => {
    const saved = { ...draft, label: 'Saturday', sessionId: 's1', updatedAt: '2026-04-09T00:00:00.000Z' };
    serve({ ledgers: [list(), list(saved)], sessions, writes: [fail(409, 'Changed'), ok({ saved: true })] });
    render(<BankrollView pro draft={draft} clearDraft={vi.fn()}/>);
    fireEvent.change(await screen.findByLabelText('Session name'), { target: { value: 'Friday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save to bankroll' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Update bankroll entry' }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1]).toMatchObject({ version: saved.updatedAt, record: { label: 'Friday', sessionId: 's1' } });
  });
});

describe('Linking a ledger to saved hands', () => {
  const ledger = game('2026-12-23', 0, { start: '2026-12-23T02:00:00Z', end: '2026-12-23T05:00:00Z' });
  const session = (id, playedAt, more = {}) => ({ id, playedAt, at: playedAt, hands: 40, ...more });
  const options = () => screen.getAllByRole('option').map(option => option.textContent);

  it('disables sessions that already have a ledger', () => {
    render(<SaveLedger ledger={ledger} sessions={[session('a', null, { label: 'Old', ledger: true }), session('b', null, { label: 'New' })]}/>);
    fireEvent.click(menu('Link to saved hands'));
    const [, taken, free] = screen.getAllByRole('option');
    expect(taken).toHaveTextContent(/has a ledger$/);
    expect(taken).toHaveAttribute('aria-disabled', 'true');
    expect(free).not.toHaveAttribute('aria-disabled');
  });

  it('sends a name without half an emoji', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ saved: true }) })));
    render(<SaveLedger ledger={ledger} onSaved={vi.fn()}/>);
    const name = screen.getByLabelText('Session name'), save = screen.getByRole('button', { name: 'Save to bankroll' });
    fireEvent.change(name, { target: { value: '\ud83c' } });
    expect(save).toBeDisabled();
    fireEvent.change(name, { target: { value: 'Friday\ud83c' } });
    await act(async () => { fireEvent.click(save); });
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).record.label).toBe('Friday');
  });

  it('shows the date of named sessions', () => {
    render(<SaveLedger ledger={ledger} sessions={[session('a', '2026-12-25T03:00:00Z', { label: 'Home game' }),
      session('b', '2026-12-20T02:00:00Z'), session('c', null, { label: 'Old import', hands: 1 }),
      session('d', '2026-12-21T02:00:00Z', { label: 'December · Dec 21, 2026 UTC' })]}/>);
    fireEvent.click(menu('Link to saved hands'));
    expect(options().slice(1)).toEqual(['Home game · Dec 25, 2026 UTC · 40 hands', 'Dec 20, 2026, 2:00 AM UTC · 40 hands', 'Old import · 1 hand',
      'December · Dec 21, 2026 UTC · 40 hands']);
  });

  it('warns when the hands are from another day', () => {
    const dates = ['2026-12-25T03:00:00Z', '2026-12-20T02:00:00Z', '2026-12-23T02:05:00Z', '2026-12-22T00:00:00Z', null];
    render(<SaveLedger ledger={ledger} sessions={dates.map((at, i) => session('s' + i, at, { label: 'Game ' + i }))}/>);
    const warnings = dates.map((_, i) => {
      pick('Link to saved hands', 's' + i);
      return screen.queryByRole('status')?.textContent || '';
    });
    expect(warnings[0]).toMatch(/Dec 25, 2026 .* Dec 23, 2026/);
    expect(warnings[1]).toMatch(/Dec 20, 2026 .* Dec 23, 2026/);
    expect(warnings.slice(2)).toEqual(['', '', '']);
  });
});
