import { describe, expect, it } from 'vitest';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';
import { personalDrill, gradePersonal } from './trainingPersonal.js';
import { personalSet } from './trainingDrills.js';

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
