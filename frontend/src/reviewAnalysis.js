import { ReplayEngine } from './replayerEngine.js';
import { sideToRangeKeys } from './solverEngine.js';

const holding = cards => cards?.length === 2 ? { kind: 'hand', cards } : { kind: 'unset' };

// Input is a screened hand. Replay only the prefix through this decision.
// Each deal adds a frame, so the action index excludes those deal frames.
export function analysisAt(replay, hero, decision) {
  const { street, frame, type, board } = decision;
  const { setup, actions } = replay;
  const end = frame - street;
  if (actions[end]?.seat !== hero || actions[end].type !== type) return null;
  const prefix = actions.slice(0, end + 1);
  if (prefix.some(a => (a.street ?? 0) > 3)) return null;
  const frames = ReplayEngine.buildReplay(setup, prefix, board);
  const now = frames[frame];
  if (!now || now.street !== street) return null;
  const live = now.folded.flatMap((out, i) => out ? [] : [i]);
  if (live.length !== 2) return { note: 'This decision was multiway. Equity and river solves require two players.' };
  const other = live.find(i => i !== hero);
  const mine = holding(setup.seats[hero].cards);
  if (mine.kind === 'unset') return { note: 'Your cards were missing from the hand history.' };
  const context = { mine, theirs: holding(setup.seats[other].cards), board };
  if (street !== 3) return context;

  const start = frames.find(f => f.street === 3);
  if (start.folded.filter(out => !out).length !== 2) {
    return { ...context, note: 'The river started multiway, so a heads-up solve would omit a player.' };
  }
  const bb = setup.bb;
  const effective = Math.min(start.stacks[hero], start.stacks[other]);
  if (!start.pot || !(effective > 0) || !(bb > 0) || start.nextSeat == null) {
    return { ...context, note: 'The river pot or effective stack is unavailable.' };
  }
  const seat = i => i === start.nextSeat ? 0 : 1;
  const line = prefix.filter(a => a.street === 3).map(a => ({
    seat: seat(a.seat), type: a.type,
    ...(['bet', 'raise'].includes(a.type) ? { to: Math.min(a.amount, effective) / bb } : {}),
  }));
  const pot = start.pot / bb, stack = effective / bb;
  const opener = line.find(a => a.type === 'bet');
  const jam = opener?.to === stack;
  // For a check, offer a 75% alternative without looking at any later bet.
  const pct = opener ? Number((100 * opener.to / pot).toFixed(4)) : 75;
  if (opener && !jam && (pct < 1 || pct > 900)) {
    return { ...context, note: 'The recorded bet is outside the solver’s sizing limits.' };
  }
  const spot = {
    pot, stack, chipsPerBb: bb, allIn: true,
    betSizes: jam || (!opener && Math.round(start.pot * .75) >= effective)
      ? [] : [{ id: 'review', pct, on: true }],
  };
  return { ...context, spot, reviewNode: { hero: seat(hero), line } };
}

export function riverDraft(context, opponent) {
  if (!context.spot) return null;
  const { board, mine, spot, reviewNode } = context;
  return { board, spot, oopSide: reviewNode.hero ? opponent : mine, ipSide: reviewNode.hero ? mine : opponent };
}

function restrict(side) {
  return side.kind === 'hand' ? new Set([side.cards.map(c => c.v + c.s).join('')]) : null;
}

export function reviewJob(draft, reviewNode) {
  const { board, spot, oopSide, ipSide } = draft;
  return {
    jobId: 1, board, spot, oopKeys: sideToRangeKeys(oopSide), ipKeys: sideToRangeKeys(ipSide),
    opts: { oopRestrict: restrict(oopSide), ipRestrict: restrict(ipSide), reviewNode },
  };
}
