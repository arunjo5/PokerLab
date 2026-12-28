import { chooseOption } from './testDropdown.js';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Bankroll } from './Bankroll.jsx';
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

  it('keeps missing dates off the calendar, uses only timed net for hourly and excludes snapshots', () => {
    const missing = game('2026-02-01', -999, { minutes: null, start: null, end: null, createdAt: '2026-04-12T00:00:00Z' });
    const ongoing = game('2026-04-06', 999, { stack: 10999, buyOut: 0, end: null });
    const sliced = game('2026-04-08', 1100, { end: null, minutes: null });
    const rows = orderedLedgers([missing, ongoing, sliced, games[0]], '$');
    const total = bankrollSummary(rows);
    expect(total).toMatchObject({ hourly: 3000, net: 3101, timedCount: 1, count: 3 });
    expect(total.series).toHaveLength(2);
    expect([...total.days]).toEqual([['2026-04-08', { count: 2, net: 4100 }]]);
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

  it('keeps in-progress ledgers visible and deletable even if there are no final outcomes', () => {
    const record = game('2026-04-08', 210, { buyOut: 0, stack: 10210, end: null });
    render(<Bankroll {...open} records={[record]} pro/>);
    expect(screen.getByText(/Snapshots appear only/)).toBeVisible();
    expect(screen.queryByText('Net result')).toBeNull();
    expect(screen.queryByText('Shared tables')).toBeNull();
    fireEvent.click(screen.getByText(record.label));
    expect(screen.getByText('Delete ledger')).toBeVisible();
  });

  it('finds opponents, changes pages and handles empty accounts', () => {
    const record = game('2026-04-08', -1200, { opponents: Array.from({ length: 12 }, (_, i) => ({ name: 'Player ' + i, net: 100 })) });
    const { rerender } = render(<Bankroll {...open} records={[record]} pro/>);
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
