// Use the same fictional players as the public playground, but create an
// independent copy. Saved solves and stats come from the real study engines.
import { sampleSessions, riverBoard } from '../src/playgroundData.js';
import { aggregateOpponents, analyzeHand, opponentModel, PRIOR_WEIGHT } from '../src/sessionStats.js';
import { combosFromKeys, solve } from '../src/solverEngine.js';

function savedSolve(ranges, createdAt, opponent) {
  const [oop, ip] = ranges.map(r => r.keys);
  const spot = {
    pot: 20, stack: 80, allIn: true,
    betSizes: [33, 75, 125].map(pct => ({ id: 'b' + pct, pct, on: true })),
  };
  const config = {
    board: riverBoard, spot,
    oopSide: { kind: 'range', keys: oop }, ipSide: { kind: 'range', keys: ip },
  };
  const opts = {};
  if (opponent) {
    config.exploit = {
      mode: 'exploit', villain: 'IP', source: { kind: 'opponent', name: opponent.name, obs: opponent },
      custom: { bet: 50, fold: 50, raise: 8 },
    };
    opts.exploit = { villain: 1, model: opponentModel(opponent), priorWeight: PRIOR_WEIGHT };
  }
  const { meta, exploit } = solve(riverBoard, oop, ip, spot, opts);
  const summary = {
    exploit: meta.exploitPctPot, evOOP: meta.evOOP, evIP: meta.evIP, iterations: meta.iterations,
    sizes: meta.sizeCount, oopCombos: combosFromKeys(oop), ipCombos: combosFromKeys(ip),
  };
  if (exploit) {
    const gain = (exploit.ev.exploit - exploit.ev.gtoVsModel) / spot.pot * 100;
    summary.villain = { seat: 'IP', name: opponent.name, gain };
  }
  const name = opponent ? 'Queen-high river vs ' + opponent.name : 'Queen-high river · GTO';
  return { id: opponent ? 'read' : 'baseline', name, config, summary, createdAt };
}

export function seedAccount() {
  const friday = new Date();
  friday.setDate(friday.getDate() - ((friday.getDay() + 1) % 7 + 1));
  friday.setHours(19, 0, 0, 0);
  const hands = sampleSessions.flatMap(({ label, hands }, index) => {
    const start = friday.getTime() - [0, 2, 5][index] * 86400000;
    const session = { id: 'session-' + index, label, at: new Date(start).toISOString(), playedAt: new Date(start).toISOString() };
    return hands.map(({ id, number, replay }, i) => {
      const createdAt = new Date(start + i * 90000).toISOString();
      return {
        id, handId: id, playedAt: createdAt, importedAt: createdAt, name: 'Hand #' + number, createdAt, lastAccessedAt: createdAt,
        isReplay: true, favorite: i === 0 || i === hands.length - 1,
        players: replay.setup.seats.map(seat => ({ kind: 'hand', hand: seat.cards })),
        odds: {}, board: replay.board,
        replay: { ...replay, playedAt: createdAt, session, stats: analyzeHand(replay) },
      };
    });
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [opponent] = aggregateOpponents(hands.map(row => row.replay));
  const createdAt = hands[0].createdAt;
  const ranges = [
    { id: 'oop', name: 'Big blind · river', keys: 'AA KK QQ JJ TT 99 77 44 22 AQs AJs ATs KQs QJs T9s 87s'.split(' '), createdAt },
    { id: 'ip', name: 'Button · river', keys: 'AA KK QQ JJ TT 99 88 77 AKs AQs AJs KQs QJs QTs JTs 98s AQo KQo'.split(' '), createdAt },
  ];
  const solves = [savedSolve(ranges, createdAt, opponent), savedSolve(ranges, createdAt)];
  return { hands, ranges, solves, links: [] };
}
