import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { exampleReplay } from './playgroundExample.js';
import { screenHand } from './handReview.js';
import { analysisAt, riverDraft, reviewJob } from './reviewAnalysis.js';
import { solve } from './solverEngine.js';
import { DecisionAnalysis } from './DecisionAnalysis.jsx';

function decision(replay, hero) {
  return screenHand(replay, hero).decisions.at(-1);
}

function setup(replay = exampleReplay, hero = 0) {
  const context = analysisAt(replay, hero, decision(replay, hero));
  const draft = riverDraft(context, context.theirs);
  return { context, draft, job: reviewJob(draft, context.reviewNode) };
}

function run({ board, oopKeys, ipKeys, spot, opts }) {
  return solve(board, oopKeys, ipKeys, spot, opts);
}

describe('decision analysis', () => {
  it('starts at the actual river pot with both sides in the correct seats', () => {
    const { job, draft } = setup();
    expect(draft.spot).toMatchObject({ pot: 20, stack: 80, chipsPerBb: 2, betSizes: [{ pct: 50 }] });
    expect(draft.board).toEqual(exampleReplay.board);
    expect(draft.oopSide.cards).toEqual(exampleReplay.setup.seats[1].cards);
    expect(draft.ipSide.cards).toEqual(exampleReplay.setup.seats[0].cards);
    expect(job.opts.reviewNode).toEqual({ hero: 1, line: [{ seat: 0, type: 'bet', to: 10 }, { seat: 1, type: 'call' }] });
    const result = run(job);
    expect(result.oopCount).toBe(1);
    expect(result.ipCount).toBe(1);
    expect(result.actionValues).toContainEqual({ label: 'Fold', played: false, ev: 0 });
    expect(result.actionValues).toContainEqual({ label: 'Call', played: true, ev: -10 });
    const { reviewNode, ...opts } = job.opts;
    expect(reviewNode).toBeDefined();
    const normal = run({ ...job, opts });
    expect(normal).not.toHaveProperty('actionValues');
    expect(normal.meta).toEqual(result.meta);
  });

  it('retains half-blinds on an import and never rounds the recorded action to another node', () => {
    const replay = structuredClone(exampleReplay);
    replay.actions.at(-2).amount = 23;
    const { job } = setup(replay);
    const values = run(job).actionValues;
    expect(values.find(a => a.played).ev).toBeCloseTo(-11.5);
    job.spot.chipsPerBb = 1;
    expect(run(job).actionValues).toBeNull();
  });

  it('normalizes a range against only legal opponent hands reaching the bet', () => {
    const { context } = setup();
    // Qs is on the board and Qd is in our hand. Both block some queens.
    // Every remaining pair of queens or kings still beats our top pair.
    const draft = riverDraft(context, { kind: 'range', keys: ['QQ', 'KK'] });
    const result = run(reviewJob(draft, context.reviewNode));
    expect(result.actionValues.find(a => a.played).ev).toBeCloseTo(-10);
  });

  it('caps an overbet at the effective stack for an all-in-call comparison', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].stack = 35;
    const { job } = setup(replay);
    expect(job.spot.stack).toBe(7.5);
    expect(run(job).actionValues.map(a => a.label)).toEqual(['Fold', 'Call']);
    expect(run(job).actionValues[1].ev).toBeCloseTo(-7.5);
  });

  it('opens a river all-in in the solver with the call or fold that was reviewed', () => {
    const replay = structuredClone(exampleReplay);
    replay.actions.at(-2).amount = 160;
    const { draft, job } = setup(replay);
    expect(draft.spot.betSizes).toEqual([]);
    const { nodes } = run({ ...job, opts: {} });
    expect(nodes.find(n => n.label === 'IP — facing OOP all-in').actions.map(a => a.label)).toEqual(['Fold', 'Call']);
  });

  it('prices only calls still owed after a raise, and declines an unsupported raise size', () => {
    const replay = structuredClone(exampleReplay);
    replay.actions.pop();
    replay.actions.push({ seat: 0, type: 'raise', amount: 100, street: 3 }, { seat: 1, type: 'call', street: 3 });
    const { job } = setup(replay, 1);
    const values = run(job).actionValues;
    expect(values.find(a => a.label === 'Fold').ev).toBeCloseTo(0);
    expect(values.find(a => a.played).ev).toBeCloseTo(80);
    replay.actions.at(-2).amount = 81;
    expect(run(setup(replay, 1).job).actionValues).toBeNull();
  });

  it('expects a beaten hand to fold to a raise and the best hand to call a shove', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].cards = [{ v: 'Q', s: 'd' }, { v: 'Q', s: 'h' }];
    // A set faces 10 bb from kings. No worse hand calls a raise, so raising only wins the same 30 bb.
    const values = run(setup(replay).job).actionValues;
    expect(values.find(a => a.label === 'Call').ev).toBeCloseTo(30);
    expect(values.find(a => a.label === 'Raise to 50 bb').ev).toBeCloseTo(30);

    replay.actions.splice(-2, 2, { seat: 1, type: 'bet', amount: 160, street: 3 }, { seat: 0, type: 'call', street: 3 });
    const { context } = setup(replay, 1);
    for (const opponent of [context.theirs, { kind: 'range', keys: ['QQ', '77'] }]) {
      const { actionValues } = run(reviewJob(riverDraft(context, opponent), context.reviewNode));
      expect(actionValues.find(a => a.played).ev).toBeCloseTo(-80);
    }
  });

  it('compares nothing when hardly any hand of a chosen range takes the recorded line', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].cards = [{ v: 'Q', s: 'd' }, { v: 'Q', s: 'h' }];
    const { context } = setup(replay);
    // They know about the set, so none of these hands bets into it.
    const draft = riverDraft(context, { kind: 'range', keys: ['AA', 'KK', 'JJ'] });
    expect(run(reviewJob(draft, context.reviewNode)).actionValues).toBeNull();
  });

  it('never uses later bets to set a sizing before the first check', () => {
    const replay = structuredClone(exampleReplay);
    replay.actions.splice(-2, 2, { seat: 1, type: 'check', street: 3 }, { seat: 0, type: 'bet', amount: 37, street: 3 });
    const { job } = setup(replay, 1);
    expect(job.spot.betSizes[0].pct).toBe(75);
    expect(run(job).actionValues.find(a => a.played).label).toBe('Check');
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('on-demand review', () => {
  it('compares only on request and hands the same spot to the solver', async () => {
    const onSolver = vi.fn();
    const requests = [];
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class {
      terminate = terminate;
      postMessage(job) {
        requests.push(job);
        this.onmessage({ data: { type: 'done', result: run(job) } });
      }
    });
    render(<DecisionAnalysis replay={exampleReplay} decision={decision(exampleReplay, 0)} hero={0} onSolver={onSolver}/>);
    expect(screen.getByText(/Hindsight only/)).toBeInTheDocument();
    expect(requests).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Compare EV' }));
    expect(await screen.findByText('10.00 bb below best')).toBeInTheDocument();
    expect(requests).toHaveLength(1);
    expect(terminate).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open in solver' }));
    expect(onSolver).toHaveBeenCalledWith(setup().draft);
  });

  it('does not guess mucked cards and allows an explicit range', () => {
    const onSolver = vi.fn();
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[1].cards = null;
    render(<DecisionAnalysis replay={replay} decision={decision(replay, 0)} hero={0} onSolver={onSolver}/>);
    expect(screen.queryByText('Showdown equity')).toBeNull();
    expect(screen.queryByText('Compare EV')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open in solver' }));
    expect(onSolver.mock.calls[0][0].oopSide).toEqual({ kind: 'unset' });
    fireEvent.click(screen.getByRole('button', { name: 'Set range' }));
    fireEvent.mouseDown(screen.getByRole('button', { name: 'AA' }), { button: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Save range' }));
    expect(screen.getByText('Compare EV')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open in solver' }));
    expect(onSolver.mock.calls[1][0].oopSide).toEqual({ kind: 'range', keys: ['AA'] });
  });

  it('cancels a pending comparison when switching decisions', () => {
    const terminate = vi.fn();
    vi.stubGlobal('Worker', class {
      terminate = terminate;
      postMessage() {}
    });
    const decisions = screenHand(exampleReplay, 0).decisions;
    const view = render(<DecisionAnalysis replay={exampleReplay} decision={decisions.at(-1)} hero={0}/>);
    fireEvent.click(screen.getByRole('button', { name: 'Compare EV' }));
    expect(screen.getByText('Solving…')).toBeDisabled();
    view.rerender(<DecisionAnalysis replay={exampleReplay} decision={decisions[0]} hero={0}/>);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Solving…')).toBeNull();
  });

  it('uses only the visible board for earlier-street equity and offers no river solve', () => {
    const turn = screenHand(exampleReplay, 1).decisions.find(d => d.street === 2);
    const context = analysisAt(exampleReplay, 1, turn);
    expect(context.board).toEqual(exampleReplay.board.slice(0, 4));
    expect(riverDraft(context, context.theirs)).toBeNull();
    render(<DecisionAnalysis replay={exampleReplay} decision={turn} hero={1} onSolver={vi.fn()}/>);
    expect(screen.queryByText('Open in solver')).toBeNull();
    expect(screen.queryByText('Estimated equity')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Estimate equity' }));
    expect(screen.getByText('Estimated equity')).toBeInTheDocument();
  });

  it('explains a multiway limitation without dropping a player', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats.push({ stack: 100, pos: 'BB' });
    render(<DecisionAnalysis replay={replay} decision={decision(replay, 0)} hero={0} onSolver={vi.fn()}/>);
    expect(screen.getByText(/multiway/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
