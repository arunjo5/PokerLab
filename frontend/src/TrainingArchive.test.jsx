import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bank, History, Report } from './TrainingReport.jsx';
import { TrainingProgress } from './TrainingProgress.jsx';
import { dailyPlan } from './dailyPractice.js';

const archived = { mode: 'personal', title: 'Hand #45', key: 'archived', due: '2001-01-01', archived: true };
const active = { ...archived, key: 'active', title: 'Hand #78', archived: false };

describe('training dates', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('shows the day on which the player finished a set', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const at = '2026-12-29T03:30:00.000Z'; // 7:30 PM on the 28th
    const summary = { id: 'a', at, mode: 'odds', count: 1, graded: 1, correct: 1, ms: 900, solved: 0, evLoss: 0, byStreet: [], byPosition: [] };
    render(<Report summary={summary} records={[]}/>);
    expect(screen.getByText('Dec 28, 2026 · Pot odds')).toBeVisible();
    render(<TrainingProgress history={[summary]}/>);
    expect(screen.getAllByText('Dec 28, 2026 · Pot odds')).toHaveLength(2);
  });
});

describe('archived personal mistakes', () => {
  it('retains saved history while excluding archived replays from individual, batch and daily practice', () => {
    const start = vi.fn();
    const bank = [archived, active];
    render(<Bank bank={bank} pro start={start}/>);
    expect(screen.getByText('1 due · 2 saved')).toBeVisible();
    const archivedRow = within(screen.getByText('Replay archived').closest('li'));
    expect(archivedRow.queryByText('Practice')).toBeNull();
    expect(archivedRow.queryByText('See Pro')).toBeNull();
    fireEvent.click(screen.getByText('Practice mistakes'));
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ entries: [active] }));
    const plan = dailyPlan({ pro: true, bank, history: [] });
    expect(plan.blocks.flatMap(b => b.entries || [])).toEqual([active]);
  });

  it('allows retrying failed removal in the same dialog', async () => {
    const remove = vi.fn().mockRejectedValueOnce(new Error('Retry removal'));
    render(<Bank bank={[archived]} pro remove={remove}/>);
    fireEvent.click(screen.getByLabelText('Remove Hand #45'));
    fireEvent.click(screen.getByText('Remove'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Retry removal');
    fireEvent.click(screen.getByText('Remove'));
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith(archived);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says that Free saves nothing new while spots from Pro fill the bank', () => {
    const bank = Array.from({ length: 25 }, (_, i) => ({ ...active, key: 'spot-' + i }));
    const { rerender } = render(<Bank bank={bank} unloaded={5} remaining={20}/>);
    expect(screen.getByText('25 due · 30 saved · Free keeps 25 spots')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/New mistakes and bookmarks aren’t saved.*Remove 5/);
    rerender(<Bank bank={bank} remaining={20}/>);
    expect(screen.getByText('25 due · 25 saved · Free keeps 25 spots')).toBeVisible();
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<Bank bank={bank} unloaded={5} pro/>);
    expect(screen.getByText('25+ due · 30 saved')).toBeVisible();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the remove action behind confirmation, even with no playable mistakes', () => {
    const remove = vi.fn();
    render(<Bank bank={[archived]} pro remove={remove}/>);
    expect(screen.getByText('Practice mistakes')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Remove Hand #45'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('monthly totals of earlier Free sessions', () => {
  it('are listed and counted once the last page is loaded', () => {
    const set = { mode: 'odds', at: '2026-12-20T10:00:00.000Z', count: 2, graded: 2, correct: 2, ms: 9000, solved: 0, evLoss: 0, byStreet: [], byPosition: [] };
    const history = Array.from({ length: 5 }, (_, i) => ({ ...set, id: 'set-' + i }));
    const months = [{ month: '2026-12-01T00:00:00.000Z', mode: 'odds', sessions: 3, count: 6, graded: 6, correct: 0 }];
    const { rerender } = render(<History history={history} months={months} pro more/>);
    expect(screen.getByText('10 hands across 5 sessions loaded')).toBeVisible();
    expect(screen.queryByText('Earlier sessions by month')).toBeNull();
    rerender(<History history={history} months={months} pro/>);
    expect(screen.getByText('16 hands across 8 sessions')).toBeVisible();
    const row = within(screen.getByText('Dec 2026 · Pot odds · 3 sessions').closest('tr'));
    expect(row.getByText('0 / 6')).toBeVisible();
    rerender(<History history={history} pro/>);
    expect(screen.getByText('10 hands across 5 sessions')).toBeVisible();
    expect(screen.queryByText('Earlier sessions by month')).toBeNull();
  });
});
