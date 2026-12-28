import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Bank } from './TrainingReport.jsx';
import { dailyPlan } from './dailyPractice.js';

const archived = { mode: 'personal', title: 'Hand #45', key: 'archived', due: '2001-01-01', archived: true };
const active = { ...archived, key: 'active', title: 'Hand #78', archived: false };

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

  it('keeps the remove action behind confirmation, even with no playable mistakes', () => {
    const remove = vi.fn();
    render(<Bank bank={[archived]} pro remove={remove}/>);
    expect(screen.getByText('Practice mistakes')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Remove Hand #45'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(remove).not.toHaveBeenCalled();
  });
});
