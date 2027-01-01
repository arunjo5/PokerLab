// Playing days are UTC days. vitest.config.js sets a zone west of UTC, where
// this time still belongs to the day, month and year before.
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Bankroll } from './Bankroll.jsx';
import { CoachingInsights } from './CoachingInsights.jsx';
import { LedgerTotals } from './LedgerPanel.jsx';
import { handDate, inPeriod, periodBounds, timestamp } from './historyDates.js';
import { sessionName } from './sessionStats.js';

const late = '2027-01-01T02:30:00.000Z';
const ledger = {
  key: 'a'.repeat(64), sessionId: null, label: 'Late game', hero: 'Me', unit: '$', start: late, end: '2027-01-01T04:30:00.000Z',
  minutes: 120, buyIn: 1000, buyOut: 1500, stack: 0, net: 500, opponents: [],
};

it('runs in a zone that is behind UTC', () => {
  expect(new Date(late).getFullYear()).toBe(2026);
});

it('reads a source time without a zone as UTC and refuses impossible years', () => {
  for (const value of ['2027-01-01T02:30:00', '2027-01-01 02:30', '2027-01-01T02:30:00.000Z', '2026-12-31T21:30:00-05:00']) {
    expect(timestamp(value), value).toBe(late);
  }
  expect(handDate({ startedAt: '2027-01-01 02:30:00' })).toBe(late);
  for (const value of ['1989-12-31T23:59:59Z', '2200-01-01T00:00:00Z', '0000000000', 'yesterday']) {
    expect(timestamp(value), value).toBeNull();
  }
});

it('counts the last seven days in UTC, also across a clock change', () => {
  // Clocks in New York went forward on 8 March 2026.
  expect(periodBounds({ period: '7' }, new Date('2026-03-10T23:30:00Z'))).toEqual(['2026-03-04', '2026-03-10']);
  expect(inPeriod({ playedAt: late }, ['2027-01-01', '2027-01-01'])).toBe(true);
  expect(inPeriod({ playedAt: null }, ['', ''])).toBe(false);
});

it('shows the UTC day of a session, a ledger, the bankroll calendar and a playing period', () => {
  expect(sessionName({ at: late })).toMatch(/^Jan 1, 2027, 2:30/);
  const { container, unmount } = render(<LedgerTotals ledger={ledger} handNet={500} handUnit="$"/>);
  expect(container).toHaveTextContent('Jan 1, 2027');
  unmount();

  render(<Bankroll records={[ledger]} pro onUpgrade={vi.fn()} onImport={vi.fn()} onOpen={vi.fn()} onDelete={vi.fn()}/>);
  expect(screen.getByRole('combobox', { name: 'Calendar month' })).toHaveTextContent('January 2027');
  const day = screen.getByRole('button', { name: /^Jan 1, 2027, 1 session/ });
  expect(day.style.gridColumnStart).toBe('5'); // a Friday, in weeks from Monday

  const part = { start: late, end: late, hits: 4, sample: 8 };
  const trend = { id: 'x', format: 'heads-up', title: 'Folds', before: part, after: part, delta: 0, threshold: '55%' };
  const leaks = render(<CoachingInsights section="leaks" pro analysis={{ findings: [], trends: [trend], periods: { before: part, after: part } }}/>);
  expect(leaks.container.querySelector('.ci-periods')).toHaveTextContent(/^Earlier · Jan 1, 2027/);
});
