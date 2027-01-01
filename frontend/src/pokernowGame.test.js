import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { screenHand } from './handReview.js';
import { isLedger, parseLedger } from './ledgerImport.js';
import { parsePokerNowCsv } from './pokernowCsv.js';
import { convertHand, isHoldemDeal, parsePokerNowLog } from './pokernowImport.js';
import { analyzeHand } from './sessionStats.js';

// A made-up game. Each hand is [button, chips by seat, events, more], in hundredths.
// Events are [type, seat, value] with PokerNow's numbers: 0 check, 2 big blind,
// 3 small blind, 4 live post, 5 dead post, 7 call, 8 bet or raise, 10 win, 11 fold,
// 12 show, 16 uncalled. A deal is [9, street, run]. Values are street totals.
// The chips of the next hand are the expected result of the one before.
const GAME = [
  // side pot, and a main pot that two players split
  [1, { 1: 5000, 3: 2000, 5: 3000, 7: 1000 }, [[3, 3, 50], [2, 5, 100], [8, 7, 1000], [7, 1, 1000],
    [8, 3, 2000], [11, 5], [7, 1, 2000], [9, 1], [9, 2], [9, 3], [10, 3, 2000], [10, 3, 1550], [10, 7, 1550]]],
  // seat 9 joins and posts both blinds, the small one is dead
  [3, { 1: 3000, 3: 3550, 5: 2900, 7: 1550, 9: 970 }, [[3, 5, 50], [2, 7, 100], [5, 9, 50], [4, 9, 100],
    [8, 9, 300], [11, 1], [7, 3, 300], [11, 5], [7, 7, 300], [9, 1], [0, 7], [8, 9, 200], [11, 3], [7, 7, 200],
    [9, 2], [0, 7], [0, 9], [9, 3], [8, 7, 400], [11, 9], [16, 7, 400], [10, 7, 1400]]],
  // dead button: seat 5 has left, and seat 6 sits down between the button and the small blind
  [5, { 1: 3000, 3: 3250, 6: 2000, 7: 2450, 9: 420 }, [[3, 7, 50], [2, 9, 100], [8, 1, 300], [11, 3],
    [7, 6, 300], [11, 7], [11, 9], [9, 1], [0, 6], [8, 1, 250], [7, 6, 250], [9, 2], [0, 6], [0, 1],
    [9, 3], [0, 6], [0, 1], [10, 6, 1250]]],
  // nobody posts the small blind and everyone folds
  [7, { 1: 2450, 3: 3250, 6: 2700, 7: 2400 }, [[2, 1, 100], [11, 3], [11, 6], [11, 7], [16, 1, 100], [10, 1, 0]]],
  // dead button and a straddle that gets a caller
  [9, { 1: 2450, 3: 3250, 6: 2700, 7: 2400 }, [[3, 1, 50], [2, 3, 100], ['straddle', 6, 200], [7, 7, 200],
    [11, 1], [8, 3, 800], [11, 6], [11, 7], [16, 3, 600], [10, 3, 650]]],
  // the big blind also owes a small blind, and seat 9 is back
  [1, { 1: 2400, 3: 3700, 6: 2500, 7: 2200, 9: 320 }, [[3, 3, 50], [2, 6, 100], [5, 6, 50], [5, 9, 50],
    [4, 9, 100], [11, 7], [0, 9], [8, 1, 400], [11, 3], [7, 6, 400], [11, 9], [9, 1], [8, 6, 500],
    [8, 1, 1200], [11, 6], [16, 1, 700], [10, 1, 2050]]],
  // higher blinds and an ante
  [3, { 1: 3550, 3: 3650, 6: 1550, 7: 2200, 9: 170 }, [[3, 6, 100], [2, 7, 200], [11, 9], [7, 1, 200],
    [11, 3], [7, 6, 200], [0, 7], [9, 1], [0, 6], [0, 7], [0, 1], [9, 2], [0, 6], [8, 7, 1900], [7, 1, 1900],
    [11, 6], [9, 3], [0, 7], [0, 1], [10, 1, 4500]], { level: 1, ante: 20 }],
  // both blinds are all-in for less than the blind
  [6, { 1: 5930, 3: 3630, 6: 1330, 7: 80, 9: 150 }, [[3, 7, 80], [2, 9, 150], [7, 1, 200], [8, 3, 600],
    [11, 6], [7, 1, 600], [9, 1], [8, 1, 500], [11, 3], [16, 1, 500], [9, 2], [9, 3], [10, 1, 900],
    [10, 9, 210], [10, 7, 320]], { level: 1 }],
  // run twice, one board each
  [7, { 1: 6230, 3: 3030, 6: 1330, 7: 320, 9: 210 }, [[3, 9, 100], [2, 1, 200], [11, 3], [8, 6, 1330],
    [11, 7], [11, 9], [7, 1, 1330], [12, 6, 'Ah Ad'], [12, 1, 'Kh Ks'], [9, 1], [9, 2], [9, 3],
    [9, 1, 2], [9, 2, 2], [9, 3, 2], [10, 6, 1380], [10, 1, 1380]], { level: 1 }],
];
const END = { 1: 6280, 3: 3030, 5: 2850, 6: 1380, 7: 320, 9: 110 };
const LEDGER = `player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,nit_escrow,net
"P1",p1,,,5000,,6280,0,1280
"P3",p3,,,2000,,3030,0,1030
"P5",p5,,,3000,2850,0,0,-150
"P6",p6,,,2000,,1380,0,-620
"P7",p7,,,1000,,320,0,-680
"P9",p9,,,970,,110,0,-860`;

const LEVELS = [[50, 100], [100, 200]];
const BOARDS = [null, 'Qs 7c 2d 3h 9c'.split(' '), 'Kc 8h 5s Jd 4c'.split(' ')];
const dealt = (street, run = 1) => street === 1 ? BOARDS[run].slice(0, 3) : [BOARDS[run][street + 1]];
const sum = list => list.reduce((a, b) => a + b, 0);

// The JSON export has already taken a dead post out of the stack.
function asJson([dealerSeat, chips, events, { level = 0, ante = null } = {}], i) {
  const dead = seat => sum(events.filter(e => e[0] === 5 && e[1] === seat).map(e => e[2]));
  return {
    id: 'h' + (i + 1), number: String(i + 1), gameType: 'th', cents: true, dealerSeat, ante,
    smallBlind: LEVELS[level][0], bigBlind: LEVELS[level][1],
    players: Object.entries(chips).map(([seat, stack]) =>
      ({ id: 'p' + seat, seat: +seat, name: 'P' + seat, stack: stack - dead(+seat) })),
    events: events.map(([type, seat, value]) => ({ payload: type === 9 ? { type, turn: seat, run: value || 1, cards: dealt(seat, value) }
      : type === 12 ? { type, seat, cards: value.split(' ') } : { type, seat, value } })),
  };
}

const money = n => (n / 100).toFixed(2);
const card = s => s[0] + { s: '♠', h: '♥', d: '♦', c: '♣' }[s[1]];
const cards = list => list.map(card).join(', ');
const WORDS = {
  0: 'checks', 2: 'posts a big blind of', 3: 'posts a small blind of', 4: 'posts a missed big blind of',
  5: 'posts a missing small blind of', 7: 'calls', 8: 'raises to', 10: 'collected', 11: 'folds',
  12: 'shows a', straddle: 'posts a straddle of',
};
function asLog(game) {
  const lines = game.flatMap(([button, chips, events, { level = 0, ante } = {}], i) => {
    const name = seat => `"P${seat} @ p${seat}"`;
    const prior = LEVELS[game[i - 1]?.[3]?.level || 0], blinds = LEVELS[level];
    return [
      ...['small', 'big'].flatMap((kind, k) => prior[k] === blinds[k] ? [] :
        `The game's ${kind} blind was changed from ${money(prior[k])} to ${money(blinds[k])}.`),
      `-- starting hand #${i + 1} (id: h${i + 1})  No Limit Texas Hold'em (${chips[button] ? 'dealer: ' + name(button) : 'dead button'}) --`,
      'Player stacks: ' + Object.keys(chips).map(seat => `#${seat} ${name(seat)} (${money(chips[seat])})`).join(' | '),
      ...(ante ? Object.keys(chips).map(seat => `${name(seat)} posts an ante of ${money(ante)}`) : []),
      ...(events.some(e => e[0] === 3) ? [] : ['Dead Small Blind']),
      ...events.map(([type, seat, value]) => {
        if (type === 9) {
          const board = BOARDS[value || 1];
          return ['', 'Flop', 'Turn', 'River'][seat] + (value === 2 ? ' (second run)' : '') + ': ' +
            (seat > 1 ? cards(board.slice(0, seat + 1)) : '') + ` [${cards(dealt(seat, value))}]`;
        }
        if (type === 16) return `Uncalled bet of ${money(value)} returned to ${name(seat)}`;
        if (type === 12) return `${name(seat)} shows a ${cards(value.split(' '))}.`;
        return `${name(seat)} ${WORDS[type]}` + (value == null ? '' : ' ' + money(value)) +
          (type === 10 ? ' from pot' : '') + (value === chips[seat] ? ' and go all in' : '');
      }),
      `-- ending hand #${i + 1} --`,
    ];
  });
  const quote = s => '"' + s.replaceAll('"', '""') + '"';
  return ['entry,at,order', ...lines.map((line, i) =>
    `${quote(line)},2026-05-14T20:00:00.000Z,${1000 + i}`).reverse()].join('\n');
}

// What every player won or lost in one hand. A hand must never create or lose chips.
function results(hand) {
  const nets = {};
  for (const { id } of hand.players) {
    const converted = convertHand(hand, id);
    if (!converted?.valid) return null;
    nets[id] = analyzeHand(converted.replay)?.net ?? 0;
  }
  return nets;
}

describe.each([
  ['JSON export', () => GAME.map(asJson)],
  ['text log', () => parsePokerNowCsv(asLog(GAME)).rawHands],
])('a made-up game with every kind of blind as a %s', (_, read) => {
  it('gives every player the chips of the next hand', () => {
    const chips = {};
    read().forEach((hand, i) => {
      const at = 'hand ' + (i + 1);
      for (const seat of Object.keys(GAME[i][1])) chips[seat] ??= GAME[i][1][seat];
      expect(chips, at).toMatchObject(GAME[i][1]);
      const nets = results(hand);
      expect(nets, at).not.toBeNull();
      expect(sum(Object.values(nets)), at).toBe(0);
      for (const id in nets) chips[id.slice(1)] += nets[id];
    });
    expect(chips).toEqual(END);
  });

  it('adds up to the ledger', () => {
    const totals = {};
    for (const nets of read().map(results)) for (const id in nets) totals[id] = (totals[id] || 0) + nets[id];
    for (const { id, net } of parseLedger(LEDGER).players) expect(totals[id], id).toBe(net);
  });

  it('takes positions and voluntary bets from the log', () => {
    read().forEach((hand, i) => {
      const events = GAME[i][2], preflop = events.slice(0, events.findIndex(e => e[0] === 9) >>> 0);
      for (const { id, seat } of hand.players) {
        const at = `hand ${i + 1}, ${id}`, did = type => preflop.some(e => e[0] === type && e[1] === seat);
        const { replay } = convertHand(hand, id);
        const { net, pos, vpip, pfr } = analyzeHand(replay);
        expect({ vpip, pfr }, at).toEqual({ vpip: did(7) || did(8), pfr: did(8) });
        if (did(2) || did(3)) expect(pos, at).toBe(did(2) ? 'BB' : 'SB');
        expect(screenHand(replay, replay.hero), at).toMatchObject({ net, vpip });
      }
    });
  });
});

// The same check for real games, which must not be committed. Put the log and the
// ledger of one game into frontend/games.local, which git ignores, and run
//   POKERNOW_GAME=games.local npx vitest run src/pokernowGame.test.js
const folder = process.env.POKERNOW_GAME;
describe.skipIf(!folder)('the game in POKERNOW_GAME', () => {
  it('balances in every hand and with the ledger', () => {
    const files = fs.readdirSync(folder).filter(f => /\.(json|csv)$/i.test(f))
      .map(f => [f, fs.readFileSync(path.join(folder, f), 'utf8')]);
    const ledger = files.find(([, text]) => isLedger(text));
    const problems = [];
    for (const [file, text] of files.filter(f => f !== ledger)) {
      const { rawHands } = file.endsWith('.json') ? parsePokerNowLog(text) : parsePokerNowCsv(text);
      const totals = {};
      for (const hand of rawHands) {
        const nets = isHoldemDeal(hand) ? results(hand) : null;
        if (!nets) { problems.push(`${file}: hand ${hand.number} is left out`); continue; }
        const off = sum(Object.values(nets));
        if (off) problems.push(`${file}: hand ${hand.number} is off by ${off}`);
        for (const id in nets) totals[id] = (totals[id] || 0) + nets[id];
      }
      for (const { id, name, net } of ledger ? parseLedger(ledger[1]).players : []) {
        if (id in totals && totals[id] !== net) problems.push(`${file}: ${name} has ${totals[id]}, the ledger says ${net}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
