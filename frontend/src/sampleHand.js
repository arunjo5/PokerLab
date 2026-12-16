// The homepage and the calculator open the same flop.
const card = ([v, s]) => ({ v, s });
const players = Array(9).fill(null);
players[0] = { kind: 'hand', hand: ['As', 'Ah'].map(card) };
players[4] = { kind: 'hand', hand: ['Kc', 'Qc'].map(card) };

export const sampleHand = {
  players,
  board: ['Ac', 'Jc', '4d'].map(card),
  pot: '100',
  callAmt: '50',
};

// Exact wins over the 990 possible turn/river pairs. No need to start
// simulation workers for the illustration, and there are no split pots.
export const sampleEquity = { 0: 655 / 990 * 100, 4: 335 / 990 * 100 };
