import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { matchingHand, observationFor, opponentProfiles, profileDraft, studyIdea } from './opponentProfiles.js';
import { SetupView } from './SolverSetup.jsx';
import { exploitOpts } from './SolverView.jsx';
import { exampleReplay } from './playgroundExample.js';

function row(id = '1', name = 'Reed', more = {}) {
  const replay = structuredClone(exampleReplay);
  replay.setup.seats[0].name = name;
  return { id, name: 'Hand #' + id, createdAt: '2026-02-12T17:00:00Z', replay: { ...replay, ...more } };
}

describe('opponent observations', () => {
  it('uses a recorded hero, skips sit-outs, incomplete logs and unnamed seats', () => {
    const sitting = row();
    sitting.replay.setup.seats[0].sittingOut = true;
    const inactive = row();
    inactive.replay.setup.seats[1].sittingOut = true;
    const players = opponentProfiles([
      row('a', 'A', { hero: null }), row('b', 'B', { heroAbsent: true }), row('c', '  '), row('d', 'Unknown'),
      row('e', 'E', { actions: [{ type: 'raise', seat: 8, amount: 7 }] }), sitting, inactive, row('f', ' real '),
    ]);
    expect(players.map(p => p.name)).toEqual(['real']);
  });

  it('keeps matching names in one profile but excludes ambiguous imports', () => {
    const duplicate = row('a', 'Reed', { session: { id: 'collision' } });
    duplicate.replay.setup.seats[1].name = 'Reed';
    const players = opponentProfiles([duplicate, row('b', 'Reed', { session: { id: 'collision' } }), row('c'), row('d')]);
    expect(players).toHaveLength(1);
    expect(players[0].history.map(h => h.id)).toEqual(['c', 'd']);
  });

  it('counts voluntary actions by position, classifies opening bets using the pot before action and reads first river responses', () => {
    const [player] = opponentProfiles([row()]);
    expect(player.positions.get('BTN')).toMatchObject({ hands: 1, vpip: 1, pfr: 1, chances: 0 });
    expect(player.streets[1]).toMatchObject({ betOpp: 1, bet: 1, faced: 0 });
    expect(player.streets[3]).toMatchObject({ betOpp: 0, faced: 1, call: 1 });
    expect(player.sizes).toEqual([0, 2, 0, 0, 0]);
    expect(studyIdea(player).filter).toBe('all');
  });

  it('counts a check-raise as both a chance to bet and a response, ignores later reraises', () => {
    const hand = row('1', 'Hero', { hero: 0 });
    hand.replay.setup.seats[1].name = 'Sam';
    hand.replay.actions = [
      ...hand.replay.actions.slice(0, 8),
      { street: 3, type: 'check', seat: 1 },
      { street: 3, type: 'bet', amount: 20, seat: 0 },
      { street: 3, type: 'raise', amount: 60, seat: 1 },
      { street: 3, type: 'raise', amount: 120, seat: 0 },
      { street: 3, type: 'call', seat: 1 },
    ];
    const [player] = opponentProfiles([hand]);
    expect(player.streets[3]).toEqual({ betOpp: 1, bet: 0, faced: 1, fold: 0, call: 0, raise: 1 });
    expect(player).toMatchObject({ vpip: 1, pfr: 0, chances: 1, threeBet: 0 });
    expect(profileDraft(player).exploit.villain).toBe('OOP');
  });

  it('excludes walks, calls for less and heads-up shoves from 3-bet opportunities', () => {
    const walk = row('walk', 'Hero', { hero: 0, actions: [{ seat: 0, type: 'fold' }] });
    const short = row('short', 'Hero', { hero: 0, actions: [
      { seat: 0, type: 'raise', amount: 40 }, { seat: 1, type: 'call' },
    ] });
    walk.replay.setup.seats[1].name = short.replay.setup.seats[1].name = 'Sam';
    short.replay.setup.seats[1].stack = 20;
    const shove = structuredClone(short);
    shove.id = 'shove';
    shove.replay.setup.seats[0].stack = 40;
    shove.replay.setup.seats[1].stack = 100;
    const [player] = opponentProfiles([walk, short, shove]);
    expect(player).toMatchObject({ hands: 3, chances: 0, threeBet: 0, vpip: 2, pfr: 0 });
    expect(profileDraft(player)).toBeNull();
  });

  it('measures VPIP and PFR over hands with a preflop decision, with and without the replay', () => {
    const refs = ['a', 'b'].map(c => c.repeat(64));
    const walk = row('walk', 'Hero', { hero: 0, refs, observationKey: 'c'.repeat(64), actions: [{ seat: 0, type: 'fold' }] });
    const call = row('call', 'Hero', { hero: 0, refs, observationKey: 'd'.repeat(64), actions: exampleReplay.actions.slice(0, 2) });
    for (const r of [walk, call]) r.replay.setup.seats[1].name = 'Sam';
    const directory = ['Hero', 'Sam'].map((name, i) => ({ id: name, name, isSelf: !i, refs: [{ ref: refs[i], aliases: [name] }] }));
    const archive = [walk, call].map(r => observationFor(r, 's'));
    for (const [rows, saved] of [[[walk, call], []], [[], archive]]) {
      expect(opponentProfiles(rows, { directory, archive: saved })[0]).toMatchObject({ hands: 2, acted: 1, vpip: 1, pfr: 0 });
    }
    render(<OpponentProfiles rows={[walk, call]} directory={directory}/>);
    expect(screen.getByText('1 of 1')).toBeInTheDocument();
  });

  it('keeps a player out of the solver when no river actions were seen and labels sample-size limits', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(String(i), 'Reed', { actions: [{ seat: 0, type: 'fold' }] }));
    const [player] = opponentProfiles(rows);
    expect(player.hands).toBe(50);
    expect(profileDraft(player)).toBeNull();
    expect(studyIdea(player).text).toMatch(/Few river observations/);
  });

  it('suggests isolating limpers and cold callers, not a big blind that calls raises', () => {
    const open = { seat: 0, type: 'raise', amount: 6 };
    const table = (count, actions) => Array.from({ length: 30 }, (_, i) => {
      const hand = row('h' + i, 'Hero', { hero: 0, actions: actions(i) });
      Object.assign(hand.replay.setup.seats[1], { name: 'Sam', pos: count === 2 ? 'BB' : 'SB' });
      if (count === 3) hand.replay.setup.seats.push({ name: 'Maya', stack: 180, pos: 'BB' });
      return hand;
    });
    const idea = (rows, name) => {
      const player = opponentProfiles(rows).find(p => p.name === name);
      return [studyIdea(player), player.history.filter(h => matchingHand(h, 'passive')).length];
    };
    // Sam calls 10 of 30 raises from the big blind, heads-up.
    const headsUp = table(2, i => [open, { seat: 1, type: i < 10 ? 'call' : 'fold' }]);
    expect(idea(headsUp, 'Sam')).toEqual([expect.objectContaining({ filter: 'all' }), 0]);
    // Three-handed, Sam cold-calls 10 raises in the small blind and Maya calls the same 10 in the big blind.
    const three = table(3, i => [open, ...[1, 2].map(seat => ({ seat, type: i < 10 ? 'call' : 'fold' }))]);
    expect(idea(three, 'Maya')).toEqual([expect.objectContaining({ filter: 'all' }), 0]);
    expect(idea(three, 'Sam')).toEqual([expect.objectContaining({ filter: 'passive', text: expect.stringContaining('10 of 30') }), 10]);
  });

  it('uses counts over decisions, even when many other hands had no river', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(String(i)));
    const [player] = opponentProfiles([...rows, row('13', 'Reed', { actions: [{ seat: 0, type: 'fold' }] })]);
    expect(studyIdea(player)).toMatchObject({ filter: 'response', text: expect.stringContaining('12 of 12') });
    expect(profileDraft(player).exploit.source.obs).toMatchObject({ name: 'Reed', hands: 13, call: 12, faced: 12 });
  });

  it('uses a labeled sample board with actual counts when hero folded before the river', () => {
    const hand = row('a', 'Hero', { hero: 0, actions: [
      { seat: 0, type: 'fold' }, { seat: 1, type: 'call' }, { seat: 2, type: 'check' },
      ...[1, 2].flatMap(street => [1, 2].map(seat => ({ seat, street, type: 'check' }))),
      { seat: 1, type: 'check', street: 3 }, { seat: 2, type: 'bet', street: 3, amount: 2 },
      { seat: 1, type: 'fold', street: 3 },
    ] });
    Object.assign(hand.replay.setup.seats[1], { name: 'Reed', pos: 'SB' });
    hand.replay.setup.seats.push({ name: 'Maya', stack: 180, pos: 'BB' });
    hand.replay.board[0] = { v: '3', s: 's' };
    const [player] = opponentProfiles([hand]);
    const draft = profileDraft(player);
    expect(draft.board).toEqual(exampleReplay.board);
    expect(draft.exploit.source.obs).toMatchObject({ name: 'Maya', bet: 1, betOpp: 1 });
    render(<OpponentProfiles rows={[hand]}/>);
    expect(screen.getByText(/Uses a sample board/)).toBeInTheDocument();
  });
});

describe('opponent profiles', () => {
  it.each([['a profile', [row()]], ['no profile', []]])('names the hands that are missing beside %s', (_, rows) => {
    const { rerender } = render(<OpponentProfiles rows={rows} missing={1}/>);
    expect(screen.getByText(/These stats leave out 1 hand without a saved replay or table history/)).toBeVisible();
    rerender(<OpponentProfiles rows={rows}/>);
    expect(screen.queryByText(/leave out/)).toBeNull();
  });

  it('searches, selects, opens a supporting saved hand and reports the selection to the parent', () => {
    const onSelect = vi.fn(), onOpenHand = vi.fn();
    const rows = [row('a'), row('b'), row('c', 'Maya')];
    render(<OpponentProfiles rows={rows} onOpenHand={onOpenHand} onSelect={onSelect}/>);
    expect(screen.getByRole('heading', { name: 'Reed' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Change opponent'));
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'nobody' } });
    expect(screen.getByText('No matching opponents.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'MAY' } });
    fireEvent.click(screen.getByRole('button', { name: 'Maya 1 hand' }));
    expect(onSelect).toHaveBeenCalledWith('Maya');
    expect(screen.getByRole('heading', { name: 'Maya' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'River' }));
    const evidence = within(screen.getByRole('region', { name: 'Supporting hands' }));
    fireEvent.click(evidence.getByRole('button', { name: /Hand #c/ }));
    expect(onOpenHand).toHaveBeenCalledWith('c');
    fireEvent.click(evidence.getByText('Show all hands'));
    expect(screen.getByRole('heading', { name: 'Hands together 1' })).toBeInTheDocument();
  });

  it('does not present the upload time of an undated hand as its session', () => {
    const uploaded = '2026-08-02T21:14:00.000Z', label = 'poker_now_log_pglAbCdEfGhIjKl';
    render(<OpponentProfiles rows={[
      row('old', 'Reed', { session: { id: 'a', label, at: uploaded } }),
      row('named', 'Reed', { session: { id: 'b', label: 'Friday game', at: uploaded } }),
    ]}/>);
    expect(screen.getByText('Hand #old').nextSibling).toHaveTextContent(/^Session$/);
    expect(screen.getByText('Hand #named').nextSibling).toHaveTextContent('Friday game');
  });

  it('filters hands by postflop size and stays usable with no river observations', () => {
    render(<OpponentProfiles rows={[
      row('a', 'Reed', { actions: exampleReplay.actions.slice(0, 5) }),
      row('b', 'Reed', { actions: [{ seat: 0, type: 'fold' }] }),
    ]}/>);
    expect(screen.getByRole('button', { name: 'Open exploit solver' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /⅓ to ½/ }));
    expect(screen.getByText('Hand #a')).toBeInTheDocument();
    expect(screen.queryByText('Hand #b')).toBeNull();
  });

  it('opens the actual heads-up river with aggregate profile counts and editable ranges, excluding hidden cards', () => {
    const onSolver = vi.fn();
    const { unmount } = render(<OpponentProfiles rows={[row(), row('other', 'Maya')]} selected="Reed" onSolver={onSolver}/>);
    fireEvent.click(screen.getByRole('button', { name: 'Open exploit solver' }));
    const draft = onSolver.mock.calls[0][0];
    expect(draft.board).toEqual(exampleReplay.board);
    expect(draft.spot).toMatchObject({ pot: 20, stack: 80, chipsPerBb: 2 });
    expect(draft.oopSide.kind).toBe('range');
    expect(draft.ipSide.kind).toBe('range');
    expect(draft.exploit).toMatchObject({ mode: 'exploit', villain: 'IP', source: { name: 'Reed', kind: 'opponent' } });
    const otherUnits = [{ name: 'Reed', hands: 500, faced: 50, fold: 25, raise: 10, call: 15, betOpp: 0, bet: 0 }];
    expect(exploitOpts(draft.exploit, otherUnits)).toMatchObject({
      villain: 1, model: { bet: null, fold: { hits: 0, opps: 1 }, raise: { hits: 0, opps: 1 } },
    });
    unmount();
    render(<SetupView {...draft} pro opponents={{ list: otherUnits, loaded: true }}/>);
    expect(screen.getByRole('heading', { name: 'Exploit solver' })).toBeInTheDocument();
    expect(screen.getByText(/Profile snapshot · 1 hand/)).toBeInTheDocument();
    expect(screen.queryByText(/Imports changed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Solve' })).toBeEnabled();
  });
});
