import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { exampleReplay } from './playgroundExample.js';
import { solve } from './solverEngine.js';
import { screenSession } from './reviewSession.js';
import { defaults } from './training.js';
import { makeDrill } from './trainingCatalog.js';
import { personalDrill } from './trainingPersonal.js';
import { trainingRanges, trainingResult, trainingSolve } from './trainingSolve.js';
import TrainingSolve from './TrainingSolve.jsx';

function river(hero = 0, replay = exampleReplay) {
  const row = screenSession([{ id: 'h', replay: { ...replay, hero } }]).hands[0];
  return personalDrill(row, row.decisions.at(-1).frame);
}
function run({ board, oopKeys, ipKeys, spot, opts }) {
  const result = solve(board, oopKeys, ipKeys, spot, { ...opts, iterations: 48 });
  return trainingResult(result, opts.exploit);
}
const call = { value: 'call' };

describe('decision-specific river solver', () => {
  it.each(['river', 'exploit'])('accepts every offered %s action on curated leading and facing spots', mode => {
    for (const decision of ['leading', 'facing']) {
      const config = { ...defaults(mode), decision };
      const drill = { ...makeDrill(mode, config, 42), config };
      for (const { value } of drill.options) {
        const answer = { value, ...(drill.sizing?.action === value && { size: drill.sizing.suggested }) };
        const { job } = trainingSolve(drill, answer);
        expect(run(job).loss).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('scores the actual hand inside a range, without using showdown or later action', () => {
    const drill = { ...river(), range: ['AA', 'KK'] };
    const { job, draft } = trainingSolve(drill, call);
    expect(job.oopKeys).toEqual(['AA', 'KK']);
    expect(job.ipKeys).toContain('QJo');
    expect(job.ipKeys.length).toBeGreaterThan(1);
    expect(job.opts.reviewNode.heroCombo).toEqual(exampleReplay.setup.seats[0].cards);
    expect(job.spot).toMatchObject({ pot: 30, stack: 80 });
    expect(draft.spot).toMatchObject({ pot: 20, stack: 80 });
    expect(run(job).values).toContainEqual({ label: 'Call', played: true, ev: -10 });
    const changed = structuredClone(exampleReplay);
    changed.setup.seats[1].cards = null;
    changed.won = null;
    changed.actions.at(-1).type = 'fold';
    expect(trainingSolve({ ...river(0, changed), range: drill.range }, call).job).toEqual(job);
  });

  it('treats the supplied range as conditional on the current wager and accounts for blockers', () => {
    // Qd in the player's hand and Qs on board leave one QQ combo.
    // 88 still has six combos. EV = (6 * 30 - 10) / 7.
    const { job } = trainingSolve({ ...river(), range: ['QQ', '88'] }, call);
    expect(run(job).values.find(a => a.played).ev).toBeCloseTo(170 / 7);
    expect(run({ ...job, ipKeys: ['KK'] })).toBeNull();
  });

  it('uses a custom bet or raise exactly and keeps other alternatives', () => {
    const raise = trainingSolve(river(), { value: 'raise', size: 33.5 });
    const values = run(raise.job).values;
    expect(values.find(a => a.played).label).toBe('Raise to 33.5 bb');
    expect(values.some(a => a.label === 'Raise to 50 bb')).toBe(true);
    const bet = trainingSolve(river(1), { value: 'bet', size: 7.5 });
    expect(run(bet.job).values.find(a => a.played).label).toBe('Bet 7.5 bb');
    expect(trainingSolve(river(), { value: 'raise', size: 33.4 }).job).toBeUndefined();
    expect(trainingSolve(river(), { value: 'raise', size: 19 }).job).toBeUndefined();
  });

  it('counts earlier investments as sunk and returns zero for a fold facing a raise', () => {
    const replay = structuredClone(exampleReplay);
    replay.actions.splice(-1, 1, { seat: 0, type: 'raise', amount: 81, street: 3 },
      { seat: 1, type: 'fold', street: 3 });
    const drill = { ...river(1, replay), range: ['AA'] };
    const result = run(trainingSolve(drill, call).job);
    expect(result.values).toContainEqual({ label: 'Call', played: true, ev: -30.5 });
    expect(result.values).toContainEqual({ label: 'Fold', played: false, ev: 0 });
  });

  it('uses opponent reply locks for modeled exercises and forwards the model to the full setup', () => {
    const rates = { bet: 50, fold: 100, raise: 0 };
    const drill = { ...river(), mode: 'exploit', config: { profile: 'custom', rates } };
    const { job, draft } = trainingSolve(drill, { value: 'raise', size: 32 });
    const result = run(job);
    expect(result.locks.fold.achieved).toBeCloseTo(1);
    expect(result.values.find(a => a.played).ev).toBeCloseTo(drill.pot);
    expect(draft.exploit).toMatchObject({ mode: 'exploit', custom: rates, villain: 'OOP' });
    expect(trainingSolve({ ...drill, config: { profile: 'balanced', rates } }, call).job.opts.exploit).toBeUndefined();
  });

  it('resolves a curated check-back immediately and does not apply later bets', () => {
    const drill = {
      ...river(), mode: 'river', river: undefined, call: 0, pot: 20, eligiblePot: undefined,
      seats: river().seats.map(seat => ({ ...seat, stack: 80, bet: 0 })),
      range: ['88'], config: { profile: 'custom', rates: { bet: 100, raise: 0, fold: 0 } },
    };
    const { job } = trainingSolve(drill, { value: 'check' });
    const result = run(job);
    expect(result.values.find(a => a.played).ev).toBeCloseTo(20);
    expect(result.locks.bet).toBeNull();
  });

  it('offers only fold and call against a covering bet and ignores unmatched chips', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].stack = 35;
    const drill = { ...river(0, replay), range: ['88'] };
    const { job } = trainingSolve(drill, call);
    const result = run(job);
    expect(result.values.map(a => a.label)).toEqual(['Fold', 'Call']);
    expect(result.values.find(a => a.played).ev).toBeCloseTo(27.5);
    expect(result.loss).toBe(0);
  });

  it('declines multiway play, incomplete boards and unavailable choices', () => {
    const drill = river();
    for (const invalid of [
      { ...drill, seats: [...drill.seats, { stack: 20 }] },
      { ...drill, street: 'turn' },
      { ...drill, board: drill.board.slice(0, 4) },
      { ...drill, mode: 'sizing', solution: { category: 'math' } },
    ]) expect(trainingSolve(invalid, call).job).toBeUndefined();
    expect(trainingSolve(drill, { value: 'check' }).job).toBeUndefined();
    expect(trainingResult({ actionValues: [{ played: true, ev: 0 }, { played: false, ev: NaN }] })).toBeNull();
    expect(trainingResult({ actionValues: [{ played: true, ev: 0 }, { played: false, ev: 2 }] }, true)).toBeNull();
    const blocked = { ...drill, board: [...drill.board.slice(0, 3), { v: 'Q', s: 'h' }, { v: 'Q', s: 'c' }] };
    expect(trainingSolve(blocked, call, { ...trainingRanges(blocked), villain: ['QQ'] }).note).toMatch(/blocked/);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('river feedback', () => {
  it('re-solves an edited range, clears old EV and opens the revised setup', async () => {
    const onResult = vi.fn(), onSolver = vi.fn(), drill = { ...river(), range: ['AA'] };
    vi.stubGlobal('Worker', class {
      terminate() {}
      postMessage(job) {
        this.onmessage({ data: { type: 'progress' } });
        this.onmessage({ data: { type: 'done', result: { actionValues: run(job).values } } });
      }
    });
    render(<TrainingSolve drill={drill} answer={call} onResult={onResult} onSolver={onSolver}/>);
    expect((await screen.findByText('· You')).parentElement).toHaveTextContent('Call · You');
    expect(onResult.mock.calls[0][0].values.find(a => a.played).ev).toBe(-10);
    fireEvent.click(screen.getByRole('button', { name: 'Edit opponent range' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Opponent range' }));
    fireEvent.click(dialog.getByText('Clear'));
    fireEvent.click(dialog.getByText('88'));
    fireEvent.click(dialog.getByText('Save range'));
    expect(onResult.mock.calls[1][0]).toBeNull();
    expect(onResult.mock.calls[2][0].values.find(a => a.played).ev).toBe(30);
    fireEvent.click(screen.getByRole('button', { name: 'Open river setup' }));
    expect(onSolver.mock.calls[0][0].oopSide.keys).toEqual(['88']);
  });

  it('terminates previous work and ignores late worker replies', () => {
    const workers = [], onResult = vi.fn();
    vi.stubGlobal('Worker', class {
      terminate = vi.fn();
      postMessage(job) { workers.push({ worker: this, job }); }
    });
    const drill = river();
    const view = render(<TrainingSolve drill={drill} answer={call} onResult={onResult}/>);
    view.rerender(<TrainingSolve drill={drill} answer={{ value: 'fold' }} onResult={onResult}/>);
    expect(workers[0].worker.terminate).toHaveBeenCalled();
    workers[0].worker.onmessage({ data: { type: 'done', result: {} } });
    expect(onResult).not.toHaveBeenCalled();
    view.unmount();
    expect(workers[1].worker.terminate).toHaveBeenCalled();
  });
});
