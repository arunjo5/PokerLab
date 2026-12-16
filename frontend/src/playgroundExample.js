import { rangeKey } from './solverEngine.js';

// Synthetic ranges. BB has more suited hands, offsuit broadways and connectors.
export const keys = Array.from({ length: 169 }, (_, i) => rangeKey(Math.floor(i / 13), i % 13));
function sampleRange(highCards, gaps, lowRank, highRank) {
  return keys.filter((key, index) => {
    const row = Math.floor(index / 13), col = index % 13;
    if (key.length === 2) return true;
    if (key.endsWith('s')) return row < highCards || col - row <= gaps;
    return row < lowRank && col < highRank;
  });
}
export const oopKeys = sampleRange(3, 4, 7, 4), ipKeys = sampleRange(2, 2, 6, 2);
export const spot = {
  pot: 20, stack: 80, allIn: false,
  betSizes: [{ id: 'half', pct: 50, on: true }, { id: 'pot', pct: 100, on: true }],
};
const cards = (s) => s.split(' ').map(([v, suit]) => ({ v, s: suit }));
export const riverBoard = cards('Qs 7h 2c 9d 4s');

// The same head-to-head example in Replay and Solver. In big blinds, the
// remaining stacks are 80 each and the pot is 20 as the river is dealt.
export const exampleReplay = {
  hero: 1, board: riverBoard, won: { 1: 80 },
  setup: {
    sb: 1, bb: 2, cents: false, ante: 0,
    seats: [
      { name: 'Reed', pos: 'BTN', stack: 180, cards: cards('Qd Jd') },
      { name: 'Hero', pos: 'BB', stack: 180, cards: cards('Kh Ks') },
    ],
  },
  actions: [
    { street: 0, seat: 0, type: 'raise', amount: 6 },
    { street: 0, seat: 1, type: 'call' },
    { street: 1, seat: 1, type: 'check' },
    { street: 1, seat: 0, type: 'bet', amount: 4 },
    { street: 1, seat: 1, type: 'call' },
    { street: 2, seat: 1, type: 'check' },
    { street: 2, seat: 0, type: 'bet', amount: 10 },
    { street: 2, seat: 1, type: 'call' },
    { street: 3, seat: 1, type: 'bet', amount: 20 },
    { street: 3, seat: 0, type: 'call' },
  ],
};
