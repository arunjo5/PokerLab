import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CoachingInsights } from './CoachingInsights.jsx';
import { analyzeCoaching } from './coachingInsights.js';
import { makeDrill } from './trainingCatalog.js';
import { dailyEntries, dailyPlan } from './dailyPractice.js';
import { exercise } from './trainingDrills.js';

const cards = str => str.match(/../g).map(([v, s]) => ({ v, s }));
const act = (seat, type, street = 0, amount) => ({ seat, type, street, amount });
const seats = ['BTN', 'BB'].map(pos => ({ pos, stack: 100 }));
const setup = { sb: 1, bb: 2, seats: [{ ...seats[0], cards: cards('QsQd') }, seats[1]] };
const flop = [act(0, 'call'), act(1, 'check')];
const checks = street => [act(1, 'check', street), act(0, 'check', street)];
const board = cards('Qh8d4s7c2h');
const pro = { pro: true };

function river(bet = 4, type = 'call') {
  const actions = [...flop, ...checks(1), ...checks(2), act(1, bet ? 'bet' : 'check', 3, bet), act(0, type, 3)];
  return { setup, hero: 0, board, actions, won: { 0: 4 + 2 * bet } };
}
function openingBet(amount, street = 1) {
  const actions = [...flop, ...(street === 1 ? [] : checks(1)), act(1, 'bet', street, amount), act(0, 'fold', street)];
  return { setup, hero: 1, actions, board: board.slice(0, street + 2), won: { 1: 4 } };
}

function defend(hero, type, size = 5) {
  const actions = [act(0, 'raise', 0, size), act(1, hero === 1 ? type : 'fold'), act(2, hero === 2 ? type : 'fold')];
  return { setup: { ...setup, seats: [seats[0], { pos: 'SB', stack: 100 }, seats[1]] }, hero, actions, board: [] };
}

function rows(replays) {
  return replays.map((replay, i) => ({ replay, name: 'Hand #' + (i + 1), id: 'h' + i }));
}
const copies = (n, replay) => Array(n).fill(replay);
const analyze = replays => analyzeCoaching(rows(replays), pro);

describe('Pattern screening', () => {
  it('uses opportunities, skips absent and unidentified players and never guesses from a showdown', () => {
    const example = river();
    const result = analyze([
      ...copies(5, example), null, { ...example, heroAbsent: true }, { ...example, hero: null },
      { ...example, hero: 3 }, { ...example, setup: { ...setup, seats: [{ ...seats[0], sittingOut: true }, seats[1]] } },
      { ...example, actions: [act(0, 'check')] },
    ]);
    expect(result).toMatchObject({ hands: 5, skipped: 6, findings: [], total: { showdowns: 5 } });
    expect(result.coverage.find(c => c.id === 'river-calls')).toMatchObject({ sample: 5, minimum: 6 });
  });

  it('separates river calls from folds, checks, smaller bets and raises, independent of payouts', () => {
    const example = river(3);
    const group = [
      ...copies(4, { ...example, won: { 1: 10 } }), ...copies(2, river(4, 'fold')),
      river(2), river(0, 'check'),
      { ...example, actions: [...example.actions.slice(0, -2), act(1, 'check', 3), act(0, 'bet', 3, 4),
        act(1, 'raise', 3, 25), act(0, 'call', 3)] },
    ];
    const { findings } = analyze(group);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ id: 'river-calls', mode: 'river', hits: 4, sample: 6, confidence: 'Low',
      config: { decision: 'facing' } });
    expect(findings[0].hands.map(h => h.id)).toEqual(['h0', 'h1', 'h2', 'h3']);
    expect(analyze(group.map(r => ({ ...r, won: null }))).findings).toEqual(findings);
  });

  it('distinguishes direct small opens in the blinds from squeezes, excessive raises and blind versus blind', () => {
    const bb = defend(2, 'fold');
    const result = analyze([
      ...copies(8, bb), ...copies(10, defend(1, 'call')), defend(2, 'fold', 10),
      { ...bb, actions: [act(0, 'raise', 0, 5), act(1, 'call'), act(2, 'fold')] },
      { ...bb, actions: [act(0, 'fold'), act(1, 'raise', 0, 5), act(2, 'call')] },
    ]);
    expect(result.findings[0]).toMatchObject({ id: 'bb-folds', hits: 8, sample: 9, config: { position: 'BB' } });
    expect(result.coverage.find(c => c.id === 'oop-entries').sample).toBe(18);
    expect(analyze(copies(10, defend(1, 'call'))).findings[0]).toMatchObject({
      id: 'oop-entries', config: { position: 'SB', decision: 'facing' },
    });
  });

  it('counts BB decisions with dead money without comparing them to ordinary blind defenses', () => {
    const regular = defend(2, 'fold');
    const unusual = defend(2, 'fold');
    unusual.setup.posts = [
      { type: 3, seat: 1, amount: 1 }, { type: 2, seat: 2, amount: 2 },
      { type: 5, seat: 0, amount: 1 },
    ];
    const result = analyze([regular, ...copies(8, unusual)]);
    expect(result).toMatchObject({ hands: 9, findings: [] });
    expect(result.coverage.find(c => c.id === 'bb-folds').sample).toBe(1);
  });

  it('only considers known holdings improving the board for possible missed value', () => {
    const strong = river(0, 'check');
    const result = analyze([...copies(2, strong), ...copies(4, { ...strong, board: cards('5s6d7h8s9c') }),
      { ...strong, setup: { ...setup, seats } }]);
    expect(result.findings[0]).toMatchObject({ id: 'river-value', hits: 2, sample: 6, config: { decision: 'leading' } });
  });

  it('targets heads-up defense only with sufficient evidence from that format', () => {
    const headsUp = { hero: 1, setup, board: [], actions: [act(0, 'raise', 0, 5), act(1, 'call')] };
    expect(analyze([...copies(6, headsUp), ...copies(4, defend(1, 'call'))]).findings).toEqual([]);
    const [focus] = analyze([...copies(10, headsUp), ...copies(4, defend(1, 'call'))]).findings;
    expect(focus.sample).toBe(10);
    expect(focus.config).toEqual({ seats: 2, position: 'BB', decision: 'facing' });
    const drill = makeDrill(focus.mode, focus.config);
    expect(drill.seats).toHaveLength(2);
    expect(drill.seats[drill.hero].pos).toBe('BB');
    expect(drill.call).toBeGreaterThan(0);
  });

  it('builds heads-up practice from recurring folds to 3-bets and checks against limps', () => {
    const games = [
      { setup, hero: 0, board: [], actions: [act(0, 'raise', 0, 5), act(1, 'raise', 0, 16), act(0, 'fold')] },
      { setup, hero: 1, board: [], actions: flop },
    ];
    const input = rows([...copies(16, games[0]), ...copies(12, games[1])])
      .map((row, i) => ({ ...row, playedAt: i < 8 ? '2026-01-01' : '2026-01-02' }));
    const { findings, trends } = analyzeCoaching(input, pro);
    expect(trends).toMatchObject([{ id: 'threebet-folds', recurring: true }]);
    expect(findings).toMatchObject([
      { format: 'heads-up', config: { decision: 'vs3bet', seats: 2, position: 'BTN' } },
      { format: 'heads-up', config: { decision: 'vsLimp', seats: 2, position: 'BB' } },
    ]);
    for (const [index, focus] of findings.entries()) {
      const plan = dailyPlan({ pro: true, focus, history: [], bank: [] });
      const drill = exercise(dailyEntries(plan, true, 'heads-up')[0]);
      expect(drill.title).toBe(['BTN vs 3-bet', 'BB vs button limp'][index]);
      expect(drill.seats[drill.hero].pos).toBe(focus.config.position);
      expect(drill.options.map(o => o.value)).toEqual(index ? ['check', 'raise'] : ['fold', 'call', 'raise']);
    }
  });

  it('only reports a change when both dated samples qualify, regardless of upload order', () => {
    const input = rows([...copies(8, defend(2, 'call')), ...copies(8, defend(2, 'fold')), defend(2, 'fold')])
      .map((row, i) => ({ ...row, createdAt: '2026-12-15', playedAt: i < 8 ? '2026-04-01' : i < 16 ? '2026-01-01' : null }));
    const analysis = analyzeCoaching(input, pro);
    expect(analysis.periods).toMatchObject({
      before: { hands: 8, vpip: 0, tbOpp: 8 }, after: { hands: 8, vpip: 8, tbOpp: 8 },
    });
    expect(analysis.trends).toMatchObject([{
      id: 'bb-folds', format: 'short-handed', before: { hits: 8, sample: 8 }, after: { hits: 0, sample: 8 },
      cleared: true, recurring: false, delta: -100,
    }]);
    expect(analyzeCoaching(input.slice(1), pro).trends).toEqual([]);
    expect(analyzeCoaching(input).periods).toBeUndefined();
    render(<CoachingInsights section="leaks" analysis={analysis} pro/>);
    expect(screen.getByText(/Below threshold now/)).toBeInTheDocument();
  });

  it('compares non-all-in sizes on the same street and retains examples of both extremes', () => {
    const small = openingBet(1);
    const large = openingBet(4);
    const split = [...copies(5, small), ...copies(5, openingBet(4, 2)), openingBet(98)];
    expect(analyze(split).findings).toEqual([]);
    const result = analyze([...split, ...copies(5, large)]);
    expect(result.findings.find(f => f.id === 'limp-checks')).toMatchObject({ sample: 16, hits: 16 });
    const finding = result.findings.find(f => f.id === 'bet-sizing');
    expect(finding).toMatchObject({ id: 'bet-sizing', hits: 10, sample: 10, split: { small: 5, large: 5 },
      config: { street: 'flop' } });
    expect(new Set(finding.hands.map(h => h.action))).toEqual(new Set(['25% pot', '100% pot']));
    const input = rows([...copies(5, small), ...copies(5, large), ...copies(10, large)])
      .map((row, i) => ({ ...row, playedAt: i < 10 ? '2026-08-15' : '2026-09-10' }));
    expect(analyzeCoaching(input, pro).trends.find(t => t.id === 'bet-sizing')).toMatchObject({
      before: { small: 5, large: 5, sample: 10 }, after: { small: 0, large: 10, sample: 10 },
      delta: -50, cleared: true,
    });
  });

  it('limits free results and strips evidence and performance data from practice planning', () => {
    const input = rows([...copies(50, river()), ...copies(24, river(0, 'check')), ...copies(10, defend(1, 'call'))]);
    const paid = analyzeCoaching(input, pro);
    expect(paid.findings.map(f => f.confidence)).toEqual(['Higher', 'Moderate', 'Low']);
    const free = analyzeCoaching(input);
    expect(free.findings).toHaveLength(2);
    expect(free.findings).toEqual(paid.findings.slice(0, 2));
    expect(free.holdings).toBeUndefined();
    expect(free.coverage).toBeUndefined();
    const practice = analyzeCoaching(input, { ...pro, practiceOnly: true });
    expect(practice.total).toBeUndefined();
    for (const f of practice.findings) {
      expect(f.hands).toEqual([]);
      expect(makeDrill(f.mode, f.config).mode).toBe(f.mode);
    }
  });
});

describe('Performance reporting', () => {
  it('uses recorded payouts, counts split pots, separates positions and orders sessions by date', () => {
    const example = river();
    const earlier = { ...example, session: { id: 'x', playedAt: '2026-02-12' } };
    const later = { ...openingBet(2), session: { id: 'y', playedAt: '2026-02-19' } };
    const result = analyze([earlier, { ...earlier, won: { 0: 6, 1: 6 } }, { ...earlier, won: null }, later]);
    expect(result.total).toMatchObject({ hands: 4, settled: 3, netBb: 4, flops: 4, showdowns: 3, settledShowdowns: 2, paid: 2, showdownNet: 3 });
    expect(result.aggression[1]).toMatchObject({ decisions: 4, aggressive: 1 });
    expect(result.aggression[3]).toMatchObject({ decisions: 3, aggressive: 0 });
    expect(result.holdings.map(h => h.key)).toEqual(['QQ', 'QQ', 'QQ']);
    expect(result.sessions.map(s => s.id)).toEqual(['y', 'x']);
    expect(result.positions.map(p => p.pos)).toEqual(['BTN', 'BB']);
  });

  it('opens supporting hands and passes the selected finding to practice', () => {
    const onPractice = vi.fn(), onOpenHand = vi.fn();
    const analysis = analyze(copies(8, river()));
    render(<CoachingInsights analysis={analysis} section="leaks" pro onPractice={onPractice} onOpenHand={onOpenHand}/>);
    fireEvent.click(screen.getByText(/Supporting hands/));
    fireEvent.click(screen.getByRole('button', { name: /Hand #1/ }));
    expect(onOpenHand).toHaveBeenCalledWith('h0', 10);
    fireEvent.click(screen.getByRole('button', { name: 'Practice' }));
    expect(onPractice).toHaveBeenCalledWith(analysis.findings[0]);
  });

  it('filters a navigable 13 by 13 matrix and shows net results for known starters', () => {
    const example = river();
    const other = { ...example, hero: 1, setup: { ...setup, seats: [setup.seats[0], { ...seats[1], cards: cards('KdAd') }] } };
    const onOpenHand = vi.fn();
    const { container } = render(<CoachingInsights section="performance" analysis={analyze([example, other])} pro onOpenHand={onOpenHand}/>);
    const matrix = within(screen.getByRole('group', { name: /Starting hand results/ }));
    expect(container.querySelectorAll('.ci-matrix button')).toHaveLength(169);
    const aks = matrix.getByRole('button', { name: 'AKs, 1 hand, -3 bb' });
    fireEvent.click(aks);
    fireEvent.click(screen.getByRole('button', { name: /Hand #2/ }));
    expect(onOpenHand).toHaveBeenCalledWith('h1', 0);
    fireEvent.keyDown(aks, { key: 'ArrowLeft' });
    expect(matrix.getByRole('button', { name: 'AA, No hands' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: /^BTN/ }));
    expect(matrix.getByRole('button', { name: 'AKs, No hands' })).toBeInTheDocument();
    expect(matrix.getByRole('button', { name: 'QQ, 1 hand, +3 bb' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('offers a live preview on Free without the premium matrix or session list', () => {
    const onUpgrade = vi.fn();
    render(<CoachingInsights section="performance" analysis={analyzeCoaching(rows([river()]))} pro={false} onUpgrade={onUpgrade}/>);
    for (const label of ['VPIP', 'PFR', '3-bet']) expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Showdown' })).toBeInTheDocument();
    expect(screen.queryByText('Session trends')).toBeNull();
    expect(screen.queryByRole('group', { name: /Starting hand results/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See Pro' }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });
});
