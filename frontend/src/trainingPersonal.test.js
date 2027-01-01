import { describe, expect, it } from 'vitest';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';
import { personalDrill, gradePersonal } from './trainingPersonal.js';
import { personalSet } from './trainingDrills.js';
import { trainingSolve } from './trainingSolve.js';

function reviewed(hero, replay = exampleReplay) {
  return screenSession([{ id: 'r1', replay: { ...replay, hero } }]).hands[0];
}

describe('personal practice', () => {
  it('keeps the tenth seat addressable when other seats are sitting out', () => {
    const setup = {
      ...exampleReplay.setup,
      seats: [exampleReplay.setup.seats[0], ...Array(8).fill({ stack: 100, sittingOut: true }), exampleReplay.setup.seats[1]],
    };
    const actions = exampleReplay.actions.map(a => ({ ...a, seat: a.seat ? 9 : 0 }));
    const row = reviewed(9, { ...exampleReplay, setup, actions });
    const [entry] = personalSet([row], true);
    expect(entry.ref.hero).toBe(9);
    expect(entry.drill.format).toBe('heads-up');
    expect(entry.drill.seats.filter(seat => !seat.sittingOut).map(s => s.pos)).toEqual(['BTN', 'BB']);
  });

  it('reconstructs the selected decision with only public cards and prior actions', () => {
    const row = reviewed(0);
    const decision = row.decisions.find(d => d.street === 1);
    const drill = personalDrill(row, decision.frame);
    expect(drill).toMatchObject({
      mode: 'personal', kind: 'action', street: 'flop', hero: 0, villain: 1, pot: 6, call: 0,
      board: exampleReplay.board.slice(0, 3), original: { value: 'bet', size: 2 },
      sizing: { min: 1, max: 87, suggested: 3, step: .5 },
    });
    expect(drill.seats[0].cards).toEqual(exampleReplay.setup.seats[0].cards);
    expect(drill.seats[1]).not.toHaveProperty('cards');
    expect(drill.history).toEqual(['Preflop · BTN · Raise to 3 bb', 'Preflop · BB · Call 2 bb', 'Flop · BB · Check']);
    expect(drill.options.map(o => o.value)).toEqual(['check', 'bet']);
    expect(drill).not.toHaveProperty('replay');
    expect(drill).not.toHaveProperty('net');
    expect(drill).not.toHaveProperty('won');
  });

  it('shows a live post and dead money separately when the small blind is absent', () => {
    const setup = {
      ...exampleReplay.setup,
      seats: [...exampleReplay.setup.seats, { pos: 'UTG', stack: 100 }],
      posts: [{ type: 2, seat: 1, amount: 2 }, { type: 4, seat: 2, amount: 2 }, { type: 5, seat: 2, amount: 1 }],
    };
    const row = reviewed(0, { setup, board: [], actions: [{ seat: 2, type: 'check' }, { seat: 0, type: 'call' }] });
    const drill = personalDrill(row, 1);
    expect(drill).toMatchObject({ pot: 2.5, call: 1, history: [
      'Preflop · BB · Big blind 1 bb', 'Preflop · UTG · Live post 1 bb',
      'Preflop · UTG · Dead blind 0.5 bb', 'Preflop · UTG · Check',
    ] });
    expect(drill.seats[2]).toMatchObject({ stack: 48.5, bet: 1 });
  });

  it('uses the best available decision and compares a choice without treating history as correct', () => {
    const drill = personalDrill(reviewed(0));
    expect(drill).toMatchObject({
      pot: 30, call: 10, street: 'river', original: { value: 'call' },
      sizing: { min: 20, max: 80, suggested: 30, action: 'raise' },
      river: { pot: 20, opening: 10, players: 2, oop: 1 },
    });
    expect(drill.options.map(o => o.value)).toEqual(['fold', 'call', 'raise']);
    expect(gradePersonal(drill, { value: 'call' })).toMatchObject({
      correct: null, target: 'Call', verdict: 'Same action as played', detail: expect.stringContaining('25.0%'),
    });
    expect(gradePersonal(drill, { value: 'fold' })).toMatchObject({ correct: null, verdict: 'Different action' });
    expect(gradePersonal(drill, null)).toMatchObject({ correct: null, verdict: 'Time expired' });
  });

  it('distinguishes the original total raise from the extra chips put in', () => {
    const row = reviewed(0);
    const drill = personalDrill(row, 0);
    expect(drill).toMatchObject({ call: .5, pot: 1.5, street: 'preflop', board: [], original: { value: 'raise', size: 3 } });
    expect(gradePersonal(drill, { value: 'raise', size: 4 })).toMatchObject({
      correct: null, target: 'Raise to 3 bb', verdict: 'Different sizing',
    });
  });

  it('caps an all-in call at the chips available and omits unavailable raises', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].stack = 35;
    const drill = personalDrill(reviewed(0, replay));
    expect(drill).toMatchObject({ call: 7.5, pot: 30, eligiblePot: 27.5 });
    expect(drill.options.map(o => o.value)).toEqual(['fold', 'call']);
    expect(drill.sizing).toBeUndefined();
    expect(gradePersonal(drill, { value: 'call' }).detail).toContain('21.4%');
  });

  it('limits a covering bet or raise to the chips an opponent can match', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].stack = 80; // 30 bb left on the river, against 80 bb
    replay.actions.at(-2).amount = 160;
    let row = reviewed(1, replay);
    const shove = personalDrill(row, row.decisions.at(-1).frame);
    expect(shove).toMatchObject({ sizing: { min: 1, max: 30 }, original: { value: 'bet', size: 30 } });
    expect(gradePersonal(shove, { value: 'bet', size: 30 }).verdict).toBe('Same action as played');
    expect(trainingSolve(shove, shove.original).job.spot.stack).toBe(30);

    // A 20 bb bet leaves 10 bb behind, so putting it all-in is less than a full raise.
    replay.actions.splice(-2, 2, { seat: 1, type: 'check', street: 3 }, { seat: 0, type: 'bet', amount: 40, street: 3 },
      { seat: 1, type: 'raise', amount: 160, street: 3 });
    row = reviewed(1, replay);
    const raise = personalDrill(row, row.decisions.at(-1).frame);
    expect(raise).toMatchObject({ sizing: { min: 30, max: 30, suggested: 30 }, original: { value: 'raise', size: 30 } });
    expect(trainingSolve(raise, raise.original).job).toBeDefined();
  });

  it('does not offer a re-raise when a short all-in comes back to the opener', () => {
    const setup = { sb: 1, bb: 2, seats: [
      { stack: 100 }, { stack: 7 }, { stack: 100 }, { stack: 100, cards: exampleReplay.setup.seats[0].cards },
    ] };
    const actions = [
      { seat: 3, type: 'raise', amount: 6 }, { seat: 0, type: 'call' },
      { seat: 1, type: 'raise', amount: 7 }, { seat: 2, type: 'fold' }, { seat: 3, type: 'call' },
    ];
    const drill = personalDrill(reviewed(3, { setup, actions, board: [] }), 4);
    expect(drill.call).toBe(0.5);
    expect(drill.options.map(o => o.value)).toEqual(['fold', 'call']);
  });

  it('counts a raise over an opponent who is all-in as a call', () => {
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].stack = 400;
    replay.actions.splice(-2, 2, { seat: 1, type: 'bet', amount: 160, street: 3 }, { seat: 0, type: 'raise', amount: 380, street: 3 });
    const drill = personalDrill(reviewed(0, replay));
    expect(drill).toMatchObject({ street: 'river', call: 80, original: { value: 'call' } });
    expect(drill.options.map(o => o.value)).toEqual(['fold', 'call']);
    const { verdict, detail } = gradePersonal(drill, { value: 'call' });
    expect(verdict).toBe('Same action as played');
    expect(detail).toMatch(/Nobody could match your raise/);
    expect(trainingSolve(drill, drill.original).job).toBeDefined();
  });

  it('counts a raise as a call when only shorter stacks are left to act', () => {
    const cards = exampleReplay.setup.seats[0].cards;
    const actions = [{ seat: 3, type: 'raise', amount: 20 }, { seat: 0, type: 'raise', amount: 60 },
      { seat: 1, type: 'fold' }, { seat: 2, type: 'fold' }];
    const options = big => {
      const seats = [{ stack: 60, cards }, { stack: 16 }, { stack: big }, { stack: 20 }];
      return personalDrill(reviewed(0, { setup: { sb: 1, bb: 2, seats }, actions, board: [] })).options.map(o => o.value);
    };
    expect(options(18)).toEqual(['fold', 'call']);
    expect(options(80)).toEqual(['fold', 'call', 'raise']);
  });

  it('skips missing cards, absent players, and decisions that do not match the replay', () => {
    const row = reviewed(0);
    expect(personalDrill(row, 999)).toBeNull();
    expect(personalDrill({ ...row, hero: 1 })).toBeNull();
    expect(personalDrill({ ...row, replay: { ...row.replay, heroAbsent: true } })).toBeNull();
    const replay = structuredClone(exampleReplay);
    replay.setup.seats[0].cards = null;
    expect(personalDrill(reviewed(0, replay))).toBeNull();
  });
});
