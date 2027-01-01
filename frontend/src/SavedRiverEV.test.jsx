import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { exampleReplay } from './playgroundExample.js';
import { solve } from './solverEngine.js';
import { SavedRiverEV } from './SavedRiverEV.jsx';

const row = (id = '42', changes = {}) => ({
  id, name: 'Hand #' + id, replay: { ...exampleReplay, hero: 0, session: { label: 'Thursday' }, ...changes },
});
const click = name => fireEvent.click(screen.getByRole('button', { name }));
afterEach(() => vi.unstubAllGlobals());

describe('EV from saved hands', () => {
  it('excludes absent, unknown, inactive, incomplete and non-river decisions', () => {
    const missing = structuredClone(row('missing'));
    missing.replay.setup.seats[0].cards = null;
    const inactive = structuredClone(row('inactive'));
    inactive.replay.setup.seats[0].sittingOut = true;
    render(<SavedRiverEV rows={[
      row('absent', { heroAbsent: true }), row('unknown', { hero: null }), missing, inactive,
      row('flop', { board: exampleReplay.board.slice(0, 3) }),
      row('no-action', { actions: exampleReplay.actions.slice(0, 7) }),
    ]}/>);
    click('Browse decisions');
    expect(screen.getByRole('status')).toHaveTextContent('No supported decisions');
    expect(screen.queryByRole('button', { name: /Compare EV/ })).toBeNull();
  });

  it('names sessions by their playing date, never by the upload time', () => {
    const uploaded = '2026-08-02T21:14:00.000Z', started = '2026-07-19T01:25:00.000Z';
    const saved = (id, playedAt, dates) => ({ createdAt: uploaded, playedAt,
      ...row(id, { session: { id: 's' + id, label: 'poker_now_log_pglAbCdEfGhIjKl', ...dates } }) });
    render(<SavedRiverEV rows={[
      // Imports before December 2026 stored only the upload time.
      saved('1', null, { at: uploaded }),
      saved('2', started, { at: uploaded }),
      saved('3', null, { at: null, playedAt: null, importedAt: uploaded }),
      saved('4', '2026-07-19T03:40:00.000Z', { at: started, playedAt: started, importedAt: uploaded }),
    ]}/>);
    click('Browse decisions');
    const names = screen.getAllByText(/^Hand #/).map(el => el.nextSibling.textContent);
    expect(names).toEqual(['Session', expect.stringMatching(/^Jul 19, 2026, 1:25 AM/),
      'Session', expect.stringMatching(/^Jul 19, 2026, 1:25 AM/)]);
  });

  it('limits the visible list, searches by hand, solves only the chosen decision and cancels work on close', () => {
    const jobs = [], terminate = vi.fn();
    vi.stubGlobal('Worker', class {
      terminate = terminate;
      postMessage(job) { jobs.push(job); }
    });
    const { rerender } = render(<SavedRiverEV rows={Array.from({ length: 14 }, (_, i) => row(String(i)))}/>);
    click('Browse decisions');
    expect(screen.getByRole('status')).toHaveTextContent('14 decisions');
    expect(screen.getAllByRole('button', { name: /Compare EV/ })).toHaveLength(4);
    click('Next decisions');
    expect(screen.getByText('Hand #4')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '#13' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 decision');
    expect(jobs).toHaveLength(0);
    click(/Compare EV for Hand #13/);
    expect(jobs).toHaveLength(1);
    click('All decisions');
    expect(terminate).toHaveBeenCalledTimes(1);
    click(/Compare EV for Hand #13/);
    click('Close decisions');
    expect(terminate).toHaveBeenCalledTimes(2);
    click('Browse decisions');
    click(/Compare EV for Hand #0/);
    rerender(<SavedRiverEV rows={[row('other')]}/>);
    expect(terminate).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('Solving river…')).toBeNull();
  });

  it('compares the recorded choice against alternatives, edits the sample range and opens the hand and setup', () => {
    const onOpenHand = vi.fn(), onSolver = vi.fn(), jobs = [];
    vi.stubGlobal('Worker', class {
      terminate() {}
      postMessage(job) {
        jobs.push(job);
        const result = solve(job.board, job.oopKeys, job.ipKeys, job.spot, { ...job.opts, iterations: 24 });
        this.onmessage({ data: { type: 'done', result } });
      }
    });
    render(<SavedRiverEV rows={[row()]} onOpenHand={onOpenHand} onSolver={onSolver}/>);
    click('Browse decisions');
    click(/Compare EV for Hand #42 · Call/);
    expect(jobs[0].opts.reviewNode).toMatchObject({
      heroCombo: exampleReplay.setup.seats[0].cards, line: [{ seat: 1, type: 'call' }],
    });
    expect(jobs[0].oopKeys.length).toBeGreaterThan(1);
    expect(jobs[0].opts.oopRestrict).toBeUndefined();
    expect(screen.getByText('· You').parentElement).toHaveTextContent('Call · You');
    expect(screen.getByText('Fold')).toBeInTheDocument();
    click('Edit opponent range');
    const editor = within(screen.getByRole('dialog', { name: 'Opponent range' }));
    for (const text of ['Clear', 'AA', 'Save range']) fireEvent.click(editor.getByText(text));
    expect(jobs[1].oopKeys).toEqual(['AA']);
    expect(screen.getByText('10.00 bb below best')).toBeInTheDocument();
    click('Open river setup');
    expect(onSolver.mock.calls[0][0].oopSide).toEqual({ kind: 'range', keys: ['AA'] });
    click('Replay hand');
    expect(onOpenHand).toHaveBeenCalledWith('42', 12);
  });
});
