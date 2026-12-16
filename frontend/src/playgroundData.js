// Local fixtures for the public demo. Hands are synthetic, in chips, and use
// the same replay format as imports. No user data or session state is read.
import { cardToId, evaluate7, makeDeck } from './pokerEngine.js';
import { ReplayEngine } from './replayerEngine.js';
import { exampleReplay } from './playgroundExample.js';
export { riverBoard } from './playgroundExample.js';

function sampleHand(number, hero, opponent, random, featured) {
  if (featured) return { id: 'sample-' + number, number, replay: exampleReplay };
  const deck = makeDeck();
  const draw = () => deck.splice(Math.floor(random() * deck.length), 1)[0];
  const setup = {
    sb: 1, bb: 2, cents: false, ante: 0,
    seats: ['BTN', 'BB'].map((pos, i) => ({
      pos, name: hero === i ? 'Hero' : opponent, stack: 180,
      cards: [draw(), draw()],
    })),
  };
  const board = [];
  const actions = [];
  const act = (street, seat, type, amount) => actions.push({ street, seat, type, ...(amount && { amount }) });
  if (random() < 0.24) {
    act(0, 0, 'fold');
  } else {
    act(0, 0, 'raise', 6);
    if (random() < 0.27) {
      act(0, 1, 'fold');
    } else {
      if (random() < 0.18) {
        act(0, 1, 'raise', 16); act(0, 0, 'call');
      } else act(0, 1, 'call');
      for (let street = 1; street <= 3; street++) {
        while (board.length < ReplayEngine.STREET_BOARD[street]) board.push(draw());
        const bettor = random() < 0.38 ? 1 : 0;
        if (bettor === 0) act(street, 1, 'check');
        if (!bettor && random() < 0.34) {
          act(street, 0, 'check');
          continue;
        }
        act(street, bettor, 'bet', [0, 6, 12, 24][street]);
        if (random() < 0.27) {
          act(street, 1 - bettor, 'fold');
          break;
        }
        act(street, 1 - bettor, 'call');
      }
    }
  }

  const { pot, folded } = ReplayEngine.liveState(setup, actions, board);
  const scores = folded.includes(true)
    ? folded.map(fold => fold ? 0 : 1)
    : setup.seats.map(seat => evaluate7(...seat.cards.concat(board).map(cardToId)));
  const won = scores[0] === scores[1] ? { 0: pot / 2, 1: pot / 2 } : { [scores[0] > scores[1] ? 0 : 1]: pot };
  return { id: 'sample-' + number, number, replay: { setup, hero, actions, board, won } };
}

function sampleSession(label, seed, count, opponent, first = false) {
  let state = seed;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const hands = Array.from({ length: count }, (_, i) => {
    const makeHand = () => sampleHand(seed * 100 + i + 1, 1 - i % 2, opponent, random, first && i === 0);
    let hand = makeHand();
    // Open each session with a hand that can be replayed on all four streets.
    while (i === 0 && hand.replay.board.length < 5) hand = makeHand();
    return hand;
  });
  return { label, hands };
}

export const sampleSessions = [
  sampleSession('Friday night', 19, 54, 'Reed', true),
  sampleSession('Wednesday heads-up', 11, 48, 'Maya'),
  sampleSession('Sunday afternoon', 10, 60, 'Reed'),
];
