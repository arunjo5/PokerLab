import { POST, ReplayEngine as E } from './replayerEngine.js';
import { dealtIn, handFormat } from './handFormat.js';

const bb = amount => Number(amount.toFixed(3)) + ' bb';
const capitalize = name => name[0].toUpperCase() + name.slice(1);
const sized = type => type === 'bet' || type === 'raise';
const postNames = {
  [POST.BB]: 'Big blind', [POST.SB]: 'Small blind', [POST.LIVE]: 'Live post',
  [POST.DEAD]: 'Dead blind', [POST.STRADDLE]: 'Straddle',
};

function actionText(type, size) {
  if (type === 'raise') return 'Raise to ' + bb(size);
  return capitalize(type) + (size == null ? '' : ' ' + bb(size));
}

// Review frames include a deal per street. Stop before applying the recorded
// decision and copy only public information and this player's own cards.
export function personalDrill(row, frame = row?.best?.frame) {
  const d = row?.decisions?.find(item => item.frame === frame);
  const { setup, actions } = row?.replay || {};
  const hero = row?.hero;
  if (!d || !E.STREET_NAMES[d.street] || !(setup?.bb > 0) ||
      setup.seats?.[hero]?.cards?.length !== 2 || row.replay.heroAbsent) return null;
  const index = frame - d.street;
  let original = actions?.[index];
  if (original?.seat !== hero || original.type !== d.type || (original.street || 0) !== d.street) return null;

  const state = E.initState(setup);
  const units = amount => amount / setup.bb;
  const history = (setup.posts || []).map(({ seat, amount, type }) =>
    `Preflop · ${E.posLabel(setup, seat)} · ${postNames[type]} ${bb(units(amount))}`);
  let river;
  function advance(street) {
    while (state.street < street) E.advanceStreet(state);
    if (street === 3 && !river) {
      river = { oop: state.nextSeat, players: E.activeCount(state), pot: units(state.pot) };
    }
  }
  for (const action of actions.slice(0, index)) {
    const { seat, type, street = 0 } = action;
    if (street > d.street || street < state.street) return null;
    advance(street);
    if (street === 3 && type === 'bet') river.opening = units(action.amount);
    const owed = state.toCall - state.streetContrib[seat];
    const size = sized(type) ? units(action.amount) : type === 'call' ? units(Math.min(owed, state.stacks[seat])) : null;
    history.push(`${E.STREET_NAMES[street]} · ${E.posLabel(setup, seat)} · ${actionText(type, size)}`);
    E.applyAction(state, action);
  }
  advance(d.street);
  const legal = E.legalOptions(state, setup);
  if (!legal || legal.seat !== hero || state.handOver || legal.callAmt !== d.call || state.pot !== d.pot) return null;
  const live = state.folded.flatMap((folded, i) => !folded && i !== hero ? [i] : []);
  if (!live.length) return null;
  const villain = live.includes(state.aggressor) ? state.aggressor : live[0];
  const values = legal.canCall ? ['fold', 'call'] : ['check'];
  const otherMax = Math.max(...live.map(i => state.stacks[i] + state.streetContrib[i]));
  let sizing;
  if ((legal.canBet || legal.canRaise) && otherMax > legal.toCall) {
    const action = legal.canBet ? 'bet' : 'raise';
    // Chips the opponents cannot match are returned, so they are never at risk.
    const max = Math.min(legal.maxTo, otherMax);
    const min = Math.min(max, legal.canBet ? legal.minBet : legal.minRaiseTo);
    const suggested = Math.round(legal.canBet ? state.pot / 2 : 3 * legal.toCall);
    values.push(action);
    sizing = {
      action, min: units(min), max: units(max),
      suggested: units(Math.min(max, Math.max(min, suggested))),
      step: units(1),
    };
  }
  // A raise that no opponent can match puts no more at risk than a call.
  if (original.type === 'raise' && otherMax <= legal.toCall) original = { type: 'call' };
  if (values.length < 2 || !values.includes(original.type)) return null;
  const seats = setup.seats.map((seat, i) => ({
    name: seat.name || E.posLabel(setup, i), pos: E.posLabel(setup, i),
    ...(!dealtIn(seat) && { sittingOut: true }),
    stack: units(state.stacks[i]), folded: state.folded[i], bet: units(state.streetContrib[i]),
    ...(i === hero && { cards: seat.cards }),
  }));
  return {
    mode: 'personal', kind: 'action', format: handFormat(row.replay), title: E.STREET_NAMES[d.street] + ' decision',
    prompt: 'What would you do here?', street: E.STREET_NAMES[d.street].toLowerCase(),
    pot: units(state.pot), call: units(legal.callAmt), eligiblePot: units(d.eligiblePot ?? state.pot),
    board: d.board, seats, hero, villain, history, chipsPerBb: setup.bb, river,
    options: values.map(value => ({ value, label: capitalize(value) })), sizing,
    original: { value: original.type, ...(sized(original.type) && { size: Math.min(units(original.amount), sizing.max) }) },
    detail: original.type === d.type ? d.detail : 'Nobody could match your raise, so it counts as a call.',
  };
}

// Matching a historical action is not a measure of decision quality.
export function gradePersonal(drill, answer) {
  const { original, pot, call, eligiblePot } = drill;
  const matched = original.value === answer?.value;
  const sameSize = !sized(original.value) || Math.abs(original.size - answer?.size) < 1e-8;
  const target = actionText(original.value, original.size);
  const verdict = !answer ? 'Time expired' : !matched ? 'Different action' : sameSize ? 'Same action as played' : 'Different sizing';
  const price = call ? `A call needs ${(100 * call / ((eligiblePot ?? pot) + call)).toFixed(1)}% equity if betting ends here, before rake.` : '';
  const detail = [price, drill.detail].filter(Boolean).join(' ') ||
    'Consider which hands would continue and how the remaining stacks affect your options.';
  return { correct: null, verdict, detail, target, category: 'review' };
}
