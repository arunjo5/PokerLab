import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { isHandHistoryText, parseHandHistory } from './handHistory.js';
import { convertAllHands, convertHand, convertHandsFor } from './pokernowImport.js';
import { screenHand } from './handReview.js';
import { handDate } from './historyDates.js';
import { opponentProfiles } from './opponentProfiles.js';
import { ReplayEngine } from './replayerEngine.js';
import { decodeReplay, encodeReplay } from './replayShare.js';
import { runScreen } from './sessionScreenWorker.js';
import { aggregate, analyzeHand, resultUnits } from './sessionStats.js';

const DIR = 'src/__fixtures__/handhistory/';
const parseFile = (name) => parseHandHistory(fs.readFileSync(DIR + name, 'utf8'));

const card = (s) => ({ v: s[0], s: s[1] });
const cardsOf = (s) => s.split(' ').map(card);
const boardText = (b) => b.map((c) => c.v + c.s).join(' ');

// EV codes: CHECK 0, POST_BB 2, POST_SB 3, CALL 7, BET_RAISE 8, DEAL 9, WIN 10, FOLD 11, SHOW 12, END 15, UNCALLED 16
const END = { type: 15 };
const SB = { type: 3, seat: 1, value: 5 };
const BB = { type: 2, seat: 2, value: 10 };

const starsHead = (id, stamp = '2014/01/06 7:21:05') =>
  `PokerStars Hand #${id}:  Hold'em No Limit ($0.05/$0.10 USD) - ${stamp} ET`;
const TABLE = "Table 'Test' 6-max Seat #1 is the button";
const SEATS = ['Seat 1: alice ($10 in chips) ', 'Seat 2: bob ($10 in chips) '];

const hh = (body, { head = starsHead('100'), seats = SEATS } = {}) => [head, TABLE, ...seats, ...body].join('\n');
const handOf = (body, opts) => parseHandHistory(hh(body, opts)).rawHands[0];
const payloads = (body, opts) => handOf(body, opts).events.map((e) => e.payload);
const netsOf = ({ replay: { setup, actions, board, won } }) => {
  const { committed } = ReplayEngine.buildReplay(setup, actions, board).at(-1);
  return Object.fromEntries(setup.seats.map((s, i) => [s.name, (won[i] || 0) - committed[i]]));
};

describe('isHandHistoryText', () => {
  it('accepts the PokerStars header in its Hand, Game and Zoom spellings', () => {
    expect(isHandHistoryText("PokerStars Hand #1: Hold'em No Limit")).toBe(true);
    expect(isHandHistoryText("PokerStars Game #1: Hold'em No Limit")).toBe(true);
    expect(isHandHistoryText("PokerStars Zoom Hand #1: Hold'em No Limit")).toBe(true);
  });

  it('accepts a GG header past a BOM or leading blank lines', () => {
    expect(isHandHistoryText("Poker Hand #RC123: Hold'em No Limit")).toBe(true);
    expect(isHandHistoryText('﻿PokerStars Hand #1: x')).toBe(true);
    expect(isHandHistoryText('\n\n   \nPoker Hand #RC123: x')).toBe(true);
    expect(isHandHistoryText('GGPoker Hand #123: x')).toBe(true);
  });

  it('accepts a header that follows a banner line', () => {
    expect(isHandHistoryText('Exported by PokerCraft\n\nPoker Hand #RC123: x')).toBe(true);
  });

  it('rejects a PokerNow CSV, JSON, prose and an empty file', () => {
    expect(isHandHistoryText('entry,at,order\n"x",1,2')).toBe(false);
    expect(isHandHistoryText('{"hands":[]}')).toBe(false);
    expect(isHandHistoryText('a friendly game last night')).toBe(false);
    expect(isHandHistoryText('')).toBe(false);
  });

  it('accepts every specimen', () => {
    for (const f of ['stars-general.txt', 'stars-allin.txt', 'stars-showdown.txt', 'stars-multi.txt', 'gg-cash.txt', 'gg-tourney.txt']) {
      expect(isHandHistoryText(fs.readFileSync(DIR + f, 'utf8'))).toBe(true);
    }
  });
});

describe('parseHandHistory shape', () => {
  it('throws NOT_HAND_HISTORY without a header line', () => {
    expect(() => parseHandHistory('Seat 1: alice ($10 in chips)\nalice: folds')).toThrow('NOT_HAND_HISTORY');
    expect(() => parseHandHistory('')).toThrow('NOT_HAND_HISTORY');
  });

  it("keeps the site's hand id", () => {
    expect(parseFile('stars-general.txt').rawHands[0].id).toBe('109681313810');
    expect(parseFile('gg-cash.txt').rawHands[0].id).toBe('RC57841036');
    expect(parseFile('gg-tourney.txt').rawHands[0].id).toBe('TM1848372910');
  });

  it('numbers ten hands 1..10 in timestamp order', () => {
    const hands = parseFile('stars-multi.txt').rawHands;
    expect(hands.map((h) => h.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(hands.map((h) => h.id)).toEqual([
      '109673533027', '109673554313', '109673561342', '109673572373', '109673589735',
      '109673602306', '109673610680', '109673992001', '109674128046', '109674148786',
    ]);
    expect(hands[0].id).toBe(parseFile('stars-showdown.txt').rawHands[0].id);
  });

  it('sorts a newest-first file so the older hand is #1', () => {
    const text = [
      hh(['alice: folds'], { head: starsHead('200', '2014/01/06 9:00:00') }),
      hh(['bob: folds'], { head: starsHead('199', '2014/01/06 8:00:00') }),
    ].join('\n');
    expect(parseHandHistory(text).rawHands.map((h) => [h.number, h.id])).toEqual([[1, '199'], [2, '200']]);
  });

  it.each([
    ['2026/12/21 21:30:00 ET', '2026-12-22T02:30:00.000Z'],
    ['2026/07/05 21:30:00 ET', '2026-07-06T01:30:00.000Z'],
    ['2026/01/06 0:05:00 ET', '2026-01-06T05:05:00.000Z'],
    ['2026/07/06 3:30:00 CET [2026/07/05 21:30:00 ET]', '2026-07-06T01:30:00.000Z'],
    ['2008/01/23 - 15:01:31 (ET)', '2008-01-23T20:01:31.000Z'],
  ])('converts the Eastern Time of %s', (stamp, at) => {
    const head = `PokerStars Hand #1:  Hold'em No Limit ($0.05/$0.10 USD) - ${stamp}`;
    expect(handDate(handOf([], { head }))).toBe(at);
  });

  it('keeps a GG clock, which names no zone', () => {
    expect(handDate(parseFile('gg-cash.txt').rawHands[0])).toBe('2019-12-11T03:10:21.000Z');
  });

  it('starts a new hand at an id with an underscore', () => {
    const next = hh(['*** FLOP *** [2c 7d 9h]'], { head: 'Poker Hand #ring_7: NLH No Limit ($1/$2) - 2026/03/14 20:00:00' });
    const { rawHands } = parseHandHistory(hh(['alice: folds']) + '\n\n' + next);
    expect(rawHands.map((h) => [h.id, h.gameType, h.events.length])).toEqual([['100', 'th', 2], ['ring_7', 'other', 2]]);
  });

  it('builds the roster by hand count, then name', () => {
    expect(parseFile('stars-multi.txt').players).toEqual([
      { id: 'lena', name: 'lena', count: 10 },
      { id: 'milo', name: 'milo', count: 10 },
      { id: 'nina', name: 'nina', count: 10 },
      { id: 'omar', name: 'omar', count: 10 },
      { id: 'pia', name: 'pia', count: 7 },
      { id: 'quinn', name: 'quinn', count: 7 },
      { id: 'rosa', name: 'rosa', count: 7 },
      { id: 'sam', name: 'sam', count: 6 },
      { id: 'tess', name: 'tess', count: 4 },
      { id: 'uri', name: 'uri', count: 3 },
      { id: 'vera', name: 'vera', count: 3 },
      { id: 'wes', name: 'wes', count: 3 },
    ]);
  });

  it('leaves the hero null when no hand deals anyone in', () => {
    expect(parseFile('stars-general.txt').exportHeroId).toBe(null);
    expect(parseFile('stars-multi.txt').exportHeroId).toBe(null);
  });

  it('names the hero from the Dealt to line', () => {
    expect(parseFile('gg-cash.txt').exportHeroId).toBe('Hero');
    expect(parseFile('gg-tourney.txt').exportHeroId).toBe('Hero');
  });

  it('keeps the most frequent Dealt to name across hands', () => {
    const text = [
      hh(['Dealt to alice [Ad Kh]'], { head: starsHead('1', '2014/01/06 1:00:00') }),
      hh(['Dealt to bob [2c 3c]'], { head: starsHead('2', '2014/01/06 2:00:00') }),
      hh(['Dealt to alice [Qs Qd]'], { head: starsHead('3', '2014/01/06 3:00:00') }),
    ].join('\n');
    const out = parseHandHistory(text);
    expect(out.exportHeroId).toBe('alice');
    expect(out.owners).toEqual(['alice', 'bob']);
    expect(out.rawHands.map((h) => h.players[0].hand)).toEqual([['Ad', 'Kh'], undefined, ['Qs', 'Qd']]);
  });

  it('names the player with the most hands, not the first one', () => {
    const text = [['bob', 1], ['alice', 2], ['alice', 3]].map(([name, h]) =>
      hh([`Dealt to ${name} [Ad Kh]`], { head: starsHead(String(h), `2014/01/06 ${h}:00:00`) })).join('\n');
    expect(parseHandHistory(text).exportHeroId).toBe('alice');
  });

  it('keeps the order of the file if one hand has no time, and orders equal times by hand', () => {
    const file = (...hands) => parseHandHistory(hands.map(([id, stamp]) => hh([], { head: starsHead(id, stamp) })).join('\n')).rawHands.map(h => h.id);
    expect(file(['200', '2014/01/06 9:00:00'], ['199', '']).join()).toBe('200,199');
    expect(file(['202', '2014/01/06 9:00:00'], ['201', '2014/01/06 9:00:00']).join()).toBe('201,202');
  });

  it('drops the per-hand hero marker from the raw hands', () => {
    expect(parseFile('gg-cash.txt').rawHands.every((h) => !('hero' in h))).toBe(true);
  });
});

describe('per-hand fields', () => {
  it('reads seats, stacks in cents, the button and the blinds', () => {
    const h = parseFile('stars-general.txt').rawHands[0];
    expect([h.gameType, h.cents, h.dealerSeat]).toEqual(['th', true, 4]);
    expect([h.smallBlind, h.bigBlind]).toEqual([5, 10]);
    expect(h.players).toEqual([
      { seat: 1, id: 'ana', name: 'ana', stack: 4763 },
      { seat: 2, id: 'ben', name: 'ben', stack: 2500 },
      { seat: 3, id: 'cleo', name: 'cleo', stack: 2662 },
      { seat: 4, id: 'dev', name: 'dev', stack: 2000 },
      { seat: 5, id: 'eli', name: 'eli', stack: 2617 },
      { seat: 6, id: 'fay', name: 'fay', stack: 929 },
    ]);
  });

  it('sets a flat ante when every seated player posts the same one', () => {
    const general = parseFile('stars-general.txt').rawHands[0];
    expect(general.ante).toBe(2);
    expect('antes' in general).toBe(false);
    expect(parseFile('stars-allin.txt').rawHands[0].ante).toBe(2);
    expect(parseFile('stars-showdown.txt').rawHands[0].ante).toBe(0);
  });

  it('keys a big-blind ante by physical seat', () => {
    const h = parseFile('gg-tourney.txt').rawHands[0];
    expect(h.ante).toBe(0);
    expect(h.antes).toEqual({ 1: 0, 2: 600, 3: 0, 4: 0 });
  });

  it('keeps every ante by seat when one of them is short', () => {
    const seats = [1, 2, 3, 4].map(n => `Seat ${n}: p${n} (${n === 4 ? 25 : 3000} in chips)`);
    const head = "PokerStars Hand #8: Tournament #99, $5.00+$0.50 USD Hold'em No Limit - Level V (300/600) - 2026/03/14 21:05:11 ET";
    const ante = n => `p${n}: posts the ante ${n === 4 ? '25 and is all-in' : 60}`;
    const short = handOf([1, 2, 3, 4].map(ante), { head, seats });
    expect([short.ante, short.antes]).toEqual([0, { 1: 60, 2: 60, 3: 60, 4: 25 }]);
  });

  it('marks tournament chips as not cents and keeps comma thousands', () => {
    const h = parseFile('gg-tourney.txt').rawHands[0];
    expect(h.cents).toBe(false);
    expect([h.smallBlind, h.bigBlind]).toEqual([300, 600]);
    expect(h.players.map((p) => p.stack)).toEqual([12480, 9150, 23905, 6300]);
  });

  it('keeps tournament chips when a bounty or re-buy line prices dollars', () => {
    const head = "PokerStars Hand #7: Tournament #99, $5.00+$0.50 USD Hold'em No Limit - Level V (300/600) - 2026/03/14 21:05:11 ET";
    const seats = ['Seat 1: alice (12480 in chips) ', 'Seat 2: bob (9150 in chips) '];
    const h = handOf([
      'alice: posts small blind 300',
      'bob: posts big blind 600',
      'alice wins the $2.50 bounty for eliminating bob',
      'alice re-buys and receives 1500 chips for $5.00',
    ], { head, seats });
    expect(h.cents).toBe(false);
    expect([h.smallBlind, h.bigBlind]).toEqual([300, 600]);
    expect(h.players.map((p) => p.stack)).toEqual([12480, 9150]);
  });

  it('reads the stack in a seat line that also shows a bounty', () => {
    const head = "PokerStars Hand #8: Tournament #99, $2.50+$2.50+$0.50 USD Hold'em No Limit - Level I (10/20) - 2026/03/14 20:00:00 ET";
    const seats = [
      'Seat 1: ann (1,500 in chips, $2.50 bounty)',
      'Seat 2: bob (the fish) (1480 in chips, $3.75 bounty)',
      'Seat 3: cat (1520 in chips, 22000 bounty)',
    ];
    const text = hh([
      'bob (the fish): posts small blind 10',
      'cat: posts big blind 20',
      '*** HOLE CARDS ***',
      'Dealt to ann [Ah Kd]',
      'ann: raises 30 to 50',
      'bob (the fish): folds',
      'cat: folds',
      'Uncalled bet (30) returned to ann',
      'ann collected 50 from pot',
      '*** SUMMARY ***',
      'Total pot 50 | Rake 0',
      'Seat 1: ann (button) collected (50)',
      'Seat 2: bob (the fish) (small blind) folded before Flop',
      'Seat 3: cat (big blind) folded before Flop',
    ], { head, seats });
    const { rawHands, exportHeroId } = parseHandHistory(text);
    expect(rawHands[0].cents).toBe(false);
    expect(rawHands[0].players.map((p) => [p.name, p.stack])).toEqual([['ann', 1500], ['bob (the fish)', 1480], ['cat', 1520]]);
    const [hand] = convertAllHands(rawHands, exportHeroId);
    expect(hand.valid).toBe(true);
    expect(hand.summary.stakes).toBe('10/20');
    expect(hand.replay.won).toEqual({ 0: 50 });
  });

  it('reads a cash drop that sits above the seat block', () => {
    const body = ['alice: posts small blind $0.05', 'bob: posts big blind $0.10'];
    const above = [starsHead('101'), TABLE, 'Cash Drop to Pot : total $5 ', ...SEATS, ...body].join('\n');
    expect(parseHandHistory(above).rawHands[0].dead).toBe(500);
    expect(handOf(['Cash Drop to Pot : total $5 ', ...body]).dead).toBe(500);
  });

  it('sums rake from every deduction tag', () => {
    expect(parseFile('stars-general.txt').rawHands[0].rake).toBe(6);
    expect(parseFile('stars-allin.txt').rawHands[0].rake).toBe(111);
    expect(parseFile('gg-tourney.txt').rawHands[0].rake).toBe(0);
    const h = handOf([
      '*** SUMMARY ***',
      'Total pot $10 | Rake $0.50 | Jackpot $0.25 | Bingo $0.10 | Fortune $0.05 | Tax $0.02',
      'Seat 1: alice', 'Seat 2: bob',
    ]);
    expect(h.rake).toBe(92);
  });

  it('reads a Cash Drop into dead money', () => {
    expect(parseFile('gg-cash.txt').rawHands[0].dead).toBe(500);
    expect(parseFile('stars-general.txt').rawHands[0].dead).toBe(0);
  });

  it('falls back to the header blinds when nobody posts', () => {
    const h = handOf([]);
    expect([h.smallBlind, h.bigBlind, h.cents]).toEqual([5, 10, true]);
  });

  it('keeps the level when the big blind is all-in for less', () => {
    const head = "PokerStars Hand #8: Tournament #99, $5.00+$0.50 USD Hold'em No Limit - Level X (300/600) - 2026/03/14 21:05:11 ET";
    const seats = ['Seat 1: ann (9000 in chips) ', 'Seat 2: bob (9000 in chips) ', 'Seat 3: cat (20 in chips) ', 'Seat 4: dan (9000 in chips) '];
    const h = handOf([
      'bob: posts small blind 300',
      'cat: posts big blind 20 and is all-in',
      'dan: calls 600',
      'ann: folds ',
      'bob: folds ',
      'Uncalled bet (300) returned to dan',
      '*** FLOP *** [2c 7d Jh]',
      '*** TURN *** [2c 7d Jh] [3c]',
      '*** RIVER *** [2c 7d Jh 3c] [4s]',
      'dan collected 560 from side pot',
      'dan collected 60 from main pot',
    ], { head, seats });
    expect([h.smallBlind, h.bigBlind]).toEqual([300, 600]);
    const { valid, replay } = convertHand(h, 'dan');
    expect(valid).toBe(true);
    expect(replay.actions[0]).toMatchObject({ seat: 3, type: 'call', amount: 600 });
    expect(analyzeHand(replay)).toMatchObject({ bb: 600, pfr: false, vpip: true, net: 320 });
  });

  it('reads the level from a GG header that nests the ante', () => {
    const head = "Poker Hand #TM9: Tournament #99, Daily $5 Hold'em No Limit - Level1(100/200(30)) - 2026/01/05 20:15:00";
    const seats = ['Seat 1: ann (9,000 in chips)', 'Seat 2: bob (9,000 in chips)', 'Seat 3: cat (30 in chips)'];
    const h = handOf([
      'ann: posts the ante 30', 'bob: posts the ante 30', 'cat: posts the ante 30', 'bob: posts small blind 100',
    ], { head, seats });
    expect([h.smallBlind, h.bigBlind]).toEqual([100, 200]);
  });

  it('takes a short big blind of a fixed-limit hand from the smaller bet, and the small blind from its post', () => {
    const head = "PokerStars Hand #10:  Hold'em Limit ($1/$2 USD) - 2026/03/14 21:05:11 ET";
    const h = handOf(['alice: posts small blind $0.50', 'bob: posts big blind $0.40 and is all-in'], { head });
    expect([h.smallBlind, h.bigBlind]).toEqual([50, 100]);
  });

  it('trusts a full post over other stakes in the header', () => {
    const head = "PokerStars Hand #11:  8-Game (Hold'em No Limit, $1/$2 USD) - 2026/03/14 21:05:11 ET";
    const h = handOf(['alice: posts small blind $0.25', 'bob: posts big blind $0.50'], { head });
    expect([h.smallBlind, h.bigBlind]).toEqual([25, 50]);
  });

  it('finds an all-in blind that is listed before the antes', () => {
    const seats = ['Seat 1: alice ($10 in chips) ', 'Seat 2: bob ($0.09 in chips) '];
    const h = handOf([
      'alice: posts small blind $0.05', 'bob: posts big blind $0.07 and is all-in',
      'alice: posts the ante $0.02', 'bob: posts the ante $0.02',
    ], { seats });
    expect([h.smallBlind, h.bigBlind, h.ante]).toEqual([5, 10, 2]);
  });

  it('marks Omaha plo and keeps it out of the roster and the converter', () => {
    const head = "PokerStars Hand #300:  Omaha Pot Limit ($0.05/$0.10 USD) - 2014/01/06 7:21:05 ET";
    const out = parseHandHistory(hh(['alice: folds'], { head }));
    expect(out.rawHands[0].gameType).toBe('plo');
    expect(out.players).toEqual([]);
    expect(convertAllHands(out.rawHands, null)).toHaveLength(0);
  });

  it('counts only the chips of other games, and none of a hand whose chips do not add up', async () => {
    const blinds = ['alice: posts small blind $0.05', 'bob: posts big blind $0.10'];
    const steal = [...blinds, 'alice: raises $0.20 to $0.30', 'bob: folds', 'Uncalled bet ($0.20) returned to alice', 'alice collected $0.20 from pot'];
    const raked = [...blinds, 'alice: raises $0.10 to $0.20', 'bob: calls $0.10', 'alice collected $0.38 from pot', '*** SUMMARY ***', 'Total pot $0.40 | Rake $0.02'];
    const settled = ['Cash Drop to Pot : total $1', ...blinds, 'alice: raises $9.90 to $10 and is all-in', 'bob: calls $9.90 and is all-in',
      'alice: Receives Cashout ($9)', 'bob collected $20 from pot', '*** SUMMARY ***', 'Total pot $21 | Rake $1'];
    const game = (i, name) => `PokerStars Hand #30${i}:  ${name} ($0.05/$0.10 USD) - 2014/01/06 7:2${i}:05 ET`;
    const log = parseHandHistory([hh(steal), hh(steal, { head: game(2, 'Omaha Pot Limit') }), hh(raked, { head: game(3, "Hold'em Limit") }),
      hh(settled, { head: game(4, 'Omaha Pot Limit') }), hh(steal.filter((line) => line !== blinds[1]), { head: game(5, 'Omaha Pot Limit') })].join('\n\n'));
    const { report, extras, other, skipped, total } = await runScreen({ ...log, heroId: 'alice' });
    expect([report.hands.map((h) => h.net), other, skipped, total]).toEqual([[10], 1, 0, 5]);
    expect(extras.map((r) => [r.name, r.insight, r.stats.net])).toEqual([['Omaha hand #302', null, 10], ['Other game #303', null, 18], ['Omaha hand #304', null, -100]]);
    expect((await runScreen({ ...log, heroId: 'bob' })).extras.map((r) => r.stats.net)).toEqual([-10, -20, 1000]);
  });

  it('adds up another game in which an ante took the small blind and shows its currency', async () => {
    const chips = ['Seat 1: alice (₹10 in chips) ', 'Seat 2: bob (₹0.02 in chips) ', 'Seat 3: cat (₹10 in chips) '];
    const log = parseHandHistory(hh([...['alice', 'bob', 'cat'].map((name) => name + ': posts the ante ₹0.02'), 'cat: posts big blind ₹0.10', 'alice: folds',
      'Uncalled bet (₹0.10) returned to cat', 'cat collected ₹0.06 from pot'], { head: 'PokerStars Hand #300:  Omaha Pot Limit (₹0.05/₹0.10 INR) - 2014/01/06 7:21:05 ET', seats: chips }));
    expect((await runScreen({ ...log, heroId: 'cat' })).extras).toMatchObject([{ stats: { net: 4, currency: '₹' } }]);
  });

  it("counts only no-limit hold'em with a full deck and one board as hold'em", () => {
    const type = (game) => [game, handOf([], { head: `PokerStars Hand #301:  ${game} - 2026/03/14 20:00:00 ET` }).gameType];
    for (const game of [
      "Hold'em No Limit ($1/$2 USD)", "8-Game (Hold'em No Limit, $1/$2 USD)",
      "Tournament #99, Short Handed Split Bounty $10 Hold'em No Limit - Level3(50/100)",
      "Tournament #99, $25 No Limit Hold'em Special Hold'em No Limit - Level3(50/100)",
    ]) expect(type(game)).toEqual([game, 'th']);
    for (const game of [
      "Hold'em Limit ($2/$4 USD)", "HORSE (Hold'em Limit, $2/$4 USD)", "Hold'em Pot Limit ($1/$2 USD)",
      "6+ Hold'em No Limit (Button Blind $2 - Ante $2 USD)", "Split Hold'em No Limit ($1/$2 USD)",
    ]) expect(type(game)).toEqual([game, 'other']);
  });
});

describe('events', () => {
  it('records who posted the blinds', () => {
    const h = handOf(['alice: posts small blind $0.05', 'bob: posts big blind $0.10']);
    expect([h.smallBlind, h.bigBlind]).toEqual([5, 10]);
    expect(h.events.map((e) => e.payload)).toEqual([SB, BB, END]);
  });

  it('counts a call as the street total, not the added chips', () => {
    const gg = parseFile('gg-cash.txt').rawHands[0];
    const calls = gg.events.filter((e) => e.payload.type === 7).map((e) => e.payload);
    expect(calls).toEqual([{ type: 7, seat: 1, value: 5308, street: 0 }]); // $15.75 in, calls $37.33
    const general = parseFile('stars-general.txt').rawHands[0];
    expect(general.events.filter((e) => e.payload.type === 7).map((e) => e.payload.value)).toEqual([10, 50]);
  });

  it('adds every call to the blind or bet that the player already has in', () => {
    const calls = payloads([
      'alice: posts small blind $0.05', 'bob: posts big blind $0.10', 'cat: raises $0.20 to $0.30', 'alice: calls $0.25', 'bob: calls $0.20',
      '*** FLOP *** [2c 7d 9h]', 'alice: bets $0.40', 'bob: raises $0.60 to $1', 'cat: folds', 'alice: calls $0.60',
    ], { seats: [...SEATS, 'Seat 3: cat ($10 in chips) '] }).filter(p => p.type === 7);
    expect(calls.map(p => [p.seat, p.value])).toEqual([[1, 30], [2, 30], [1, 100]]);
  });

  it('takes the new total from raises X to Y', () => {
    expect(payloads(['alice: raises $0.40 to $0.50'])).toEqual([{ type: 8, seat: 1, value: 50, street: 0 }, END]);
  });

  it('adds a bet to what the seat already committed', () => {
    expect(payloads([
      'alice: posts small blind $0.05',
      'bob: posts big blind $0.10',
      'alice: bets $0.15',
    ])).toEqual([SB, BB, { type: 8, seat: 1, value: 20, street: 0 }, END]);
  });

  it('strips "and is all-in"', () => {
    const allin = parseFile('stars-allin.txt').rawHands[0];
    expect(allin.events.filter((e) => e.payload.seat === 3 && e.payload.type === 8).map((e) => e.payload.value)).toEqual([30, 1094]);
    expect(payloads(['alice: bets $5 and is all-in', 'bob: calls $5 and is all-in'])).toEqual([
      { type: 8, seat: 1, value: 500, street: 0 },
      { type: 7, seat: 2, value: 500, street: 0 },
      END,
    ]);
  });

  it.each(['posts a straddle of', 'posts straddle', 'straddle', 'straddles'])('records "%s" as a forced post', (wording) => {
    expect(payloads([
      'alice: posts small blind $0.05',
      'bob: posts big blind $0.10',
      `alice: ${wording} $0.20`,
      'bob: calls $0.10',
    ])).toEqual([SB, BB, { type: 'straddle', seat: 1, value: 20 }, { type: 7, seat: 2, value: 20, street: 0 }, END]);
  });

  it('splits a combined post into a dead small blind and a live big blind', () => {
    expect(payloads(['bob: posts big blind $0.10', 'alice: posts small & big blinds $0.15', 'bob: checks'])).toEqual([
      BB, { type: 5, seat: 1, value: 5 }, { type: 4, seat: 1, value: 10 }, { type: 0, seat: 2 }, END,
    ]);
  });

  it('lands folds, checks, shows, wins and the uncalled bet on the right seats', () => {
    expect(parseFile('stars-general.txt').rawHands[0].events.map((e) => e.payload)).toEqual([
      { type: 3, seat: 5, value: 5 },
      { type: 2, seat: 6, value: 10 },
      { type: 7, seat: 1, value: 10, street: 0 },
      { type: 11, seat: 2 },
      { type: 8, seat: 3, value: 50, street: 0 },
      { type: 11, seat: 4 },
      { type: 11, seat: 5 },
      { type: 11, seat: 6 },
      { type: 7, seat: 1, value: 50, street: 0 },
      { type: 9, cards: ['Qh', 'Jc', '3h'], turn: 1, run: 1 },
      { type: 0, seat: 1 },
      { type: 8, seat: 3, value: 95, street: 1 },
      { type: 11, seat: 1 },
      { type: 16, seat: 3, value: 95 },
      { type: 10, seat: 3, value: 121 },
      END,
    ]);
  });

  it('emits one WIN per collected line and none from the summary', () => {
    const wins = parseFile('stars-general.txt').rawHands[0].events.filter((e) => e.payload.type === 10);
    expect(wins.map((e) => e.payload)).toEqual([{ type: 10, seat: 3, value: 121 }]);
    expect(payloads(['alice collected $3 from main pot', 'alice collected $2 from side pot'])).toEqual([
      { type: 10, seat: 1, value: 300 },
      { type: 10, seat: 1, value: 200 },
      END,
    ]);
  });

  it('deals the board with a street turn and run 1', () => {
    expect(payloads([
      '*** FLOP *** [2c 7d 9h]',
      '*** TURN *** [2c 7d 9h] [3s]',
      '*** RIVER *** [2c 7d 9h 3s] [Kd]',
    ])).toEqual([
      { type: 9, cards: ['2c', '7d', '9h'], turn: 1, run: 1 },
      { type: 9, cards: ['3s'], turn: 2, run: 1 },
      { type: 9, cards: ['Kd'], turn: 3, run: 1 },
      END,
    ]);
  });

  it('tags every runout with its run', () => {
    expect(payloads([
      '*** FIRST FLOP *** [2c 7d 9h]',
      '*** SECOND FLOP *** [4c 5d 6h]',
      '*** THIRD FLOP *** [8c 8d 8h]',
      '*** FIRST TURN *** [2c 7d 9h] [3s]',
      '*** SECOND TURN *** [4c 5d 6h] [Ts]',
      '*** THIRD TURN *** [8c 8d 8h] [Js]',
    ])).toEqual([
      { type: 9, cards: ['2c', '7d', '9h'], turn: 1, run: 1 },
      { type: 9, cards: ['4c', '5d', '6h'], turn: 1, run: 2 },
      { type: 9, cards: ['8c', '8d', '8h'], turn: 1, run: 3 },
      { type: 9, cards: ['3s'], turn: 2, run: 1 },
      { type: 9, cards: ['Ts'], turn: 2, run: 2 },
      { type: 9, cards: ['Js'], turn: 2, run: 3 },
      END,
    ]);
  });

  it('takes only the last bracket on a turn or river marker', () => {
    const deals = parseFile('stars-allin.txt').rawHands[0].events.filter((e) => e.payload.type === 9);
    expect(deals.map((e) => e.payload.cards)).toEqual([['5c', '4c', '4h'], ['Qs'], ['Kc']]);
  });

  it('reads the flop from the turn line when no flop line came first', () => {
    expect(payloads(['*** TURN *** [2c 7d 9h] [3s]', '*** RIVER *** [2c 7d 9h 3s] [4d]'])).toEqual([
      { type: 9, cards: ['2c', '7d', '9h'], turn: 1, run: 1 },
      { type: 9, cards: ['3s'], turn: 2, run: 1 },
      { type: 9, cards: ['4d'], turn: 3, run: 1 },
      END,
    ]);
  });

  it('drops a show that is not two cards', () => {
    expect(payloads([
      'alice: shows [Ad Kh Qs Js] (a pair of Kings)',
      'bob: shows [7h 6h] (a full house)',
    ])).toEqual([{ type: 12, seat: 2, cards: ['7h', '6h'] }, END]);
  });

  it('takes the cards of a mucked hand from the summary', () => {
    const summary = (cards) => payloads(['alice: mucks hand', '*** SUMMARY ***', 'Total pot $0.40 | Rake $0',
      'Seat 1: alice (button) (small blind) mucked' + cards, 'Seat 2: bob (big blind) showed [Ah Kd] and won ($0.40) with a pair of Aces']);
    expect(summary(' [9h 8c]')).toEqual([{ type: 12, seat: 1, cards: ['9h', '8c'] }, END]);
    expect(summary('')).toEqual([END]); // observed hands do not name them
    expect(summary(' [9h 8c 7d 2s]')).toEqual([END]);
  });

  it('resets the street total on each new street', () => {
    expect(payloads([
      'alice: posts small blind $0.05',
      'bob: posts big blind $0.10',
      'alice: calls $0.05',
      '*** FLOP *** [2c 7d 9h]',
      'alice: bets $0.10',
    ]).filter((p) => p.type !== 9)).toEqual([
      SB, BB,
      { type: 7, seat: 1, value: 10, street: 0 },
      { type: 8, seat: 1, value: 10, street: 1 },
      END,
    ]);
  });
});

describe('noise', () => {
  it('ignores chat, even when the chat text reads like an action', () => {
    expect(payloads([
      'alice said, "nice hand"',
      'bob said, "alice: folds"',
      'alice: checks',
    ])).toEqual([{ type: 0, seat: 1 }, END]);
  });

  it('ignores table notices', () => {
    expect(payloads([
      'alice joins the table at seat #5',
      'bob leaves the table',
      'alice: sits out',
      'bob is disconnected',
      'bob is connected',
      'alice has timed out',
      "bob: doesn't show hand",
      'alice: mucks hand',
      'YurNas will be allowed to play after the button',
    ])).toEqual([END]);
  });

  it('drops a sitting-out seat that neither posts nor acts', () => {
    const seats = [...SEATS, 'Seat 3: ghost ($10 in chips) is sitting out '];
    const h = handOf(['ghost: sits out', '*** SUMMARY ***', 'Seat 1: alice', 'Seat 2: bob', 'Seat 3: ghost'], { seats });
    expect(h.players.map((p) => p.name)).toEqual(['alice', 'bob']);
    expect(h.events.map((e) => e.payload)).toEqual([END]);
  });

  it('ignores a player with no seat line', () => {
    expect(payloads([
      'zed: bets $5',
      'zed: folds',
      'Uncalled bet ($5) returned to zed',
      'zed collected $5 from pot',
    ])).toEqual([END]);
  });

  it('keeps only the seats the summary lists', () => {
    const h = handOf(['*** SUMMARY ***', 'Total pot $10 | Rake $0', 'Seat 1: alice collected ($10)']);
    expect(h.players.map((p) => p.name)).toEqual(['alice']);
  });

  it('keeps a player who posted or acted when the file ends inside the summary', () => {
    const seats = ['alice', 'bob', 'cara', 'dan'].map((name, i) => `Seat ${i + 1}: ${name} ($10 in chips)`);
    const text = [starsHead('102'), "Table 'Test' 6-max Seat #3 is the button", ...seats,
      'dan: posts small blind $0.05', 'alice: posts big blind $0.10', 'bob: folds', 'cara: raises $0.20 to $0.30', 'dan: folds', 'alice: folds',
      'Uncalled bet ($0.20) returned to cara', 'cara collected $0.25 from pot', '*** SUMMARY ***', 'Total pot $0.25 | Rake $0',
      'Seat 1: alice (big blind) folded before Flop', "Seat 2: bob folded before Flop (didn't bet)", 'Seat 3: cara (button) collected ($0.25)',
      'Seat 4: dan (small blind) folded before Flop'].join('\n');
    for (let end = text.indexOf('*** SUMMARY'); end <= text.length; end++) {
      const [{ valid, replay }] = convertHandsFor(parseHandHistory(text.slice(0, end)).rawHands, 'alice');
      expect([valid, replay.hero, replay.setup.seats.map((s) => s.name)]).toEqual([true, 2, ['cara', 'dan', 'alice', 'bob']]);
    }
  });
});

describe('through the converter', () => {
  it('converts every specimen into a valid replay', () => {
    for (const f of ['stars-general.txt', 'stars-allin.txt', 'stars-showdown.txt', 'gg-cash.txt', 'gg-tourney.txt']) {
      const out = parseFile(f);
      const conv = convertAllHands(out.rawHands, out.exportHeroId);
      expect(conv).toHaveLength(1);
      expect(conv[0].valid).toBe(true);
    }
  });

  it('gives the players of every specimen the pot less the rake', () => {
    // GG cuts both halves of an odd pot down to whole cents.
    const lost = { 'gg-cash.txt': 1 };
    for (const f of fs.readdirSync(DIR)) {
      for (const hand of parseFile(f).rawHands) {
        const nets = hand.players.map(p => analyzeHand(convertHand(hand, p.id).replay).net);
        expect(nets.reduce((a, b) => a + b, 0), `${f} #${hand.id}`).toBe(hand.dead - hand.rake - (lost[f] || 0));
      }
    }
  });

  it('converts all ten hands of the multi file', () => {
    const out = parseFile('stars-multi.txt');
    const conv = convertAllHands(out.rawHands, out.exportHeroId);
    expect(conv.map((h) => h.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(conv.every((h) => h.valid)).toBe(true);
  });

  it('rebuilds the all-in hand from the button around', () => {
    const h = convertAllHands(parseFile('stars-allin.txt').rawHands, null)[0];
    expect(h.replay.setup.seats).toEqual([
      { name: 'hana', stack: 1226, pos: 'BTN', cards: cardsOf('8h 8c') },
      { name: 'ivo', stack: 3874, pos: 'SB', cards: cardsOf('Ah Ks') },
      { name: 'jo', stack: 2106, pos: 'BB', cards: null },
      { name: 'kit', stack: 1021, pos: 'UTG', cards: null },
      { name: 'gus', stack: 1500, pos: 'CO', cards: null },
    ]);
    expect([h.replay.setup.sb, h.replay.setup.bb, h.replay.setup.ante, h.replay.setup.cents]).toEqual([5, 10, 2, true]);
    expect(h.replay.won).toEqual({ 1: 2357 });
    expect(boardText(h.replay.board)).toBe('5c 4c 4h Qs Kc');
    expect(h.summary.stakes).toBe('$0.05/$0.1');
  });

  it('gives a mucked hand to the player who mucked it', () => {
    const h = handOf([
      'alice: posts small blind $0.05', 'bob: posts big blind $0.10', 'Dealt to bob [Ah Kd]', 'alice: calls $0.05', 'bob: checks',
      '*** FLOP *** [As 7d 2c]', 'bob: checks', 'alice: checks', '*** TURN *** [As 7d 2c] [9s]', 'bob: checks', 'alice: checks',
      '*** RIVER *** [As 7d 2c 9s] [3h]', 'bob: bets $0.10', 'alice: calls $0.10',
      '*** SHOW DOWN ***', 'bob: shows [Ah Kd] (a pair of Aces)', 'alice: mucks hand ', 'bob collected $0.40 from pot',
      '*** SUMMARY ***', 'Total pot $0.40 | Rake $0 ', 'Seat 1: alice (button) (small blind) mucked [9h 8c]',
      'Seat 2: bob (big blind) showed [Ah Kd] and won ($0.40) with a pair of Aces',
    ]);
    const [{ valid, replay }] = convertAllHands([h], 'bob');
    expect(valid).toBe(true);
    expect(replay.setup.seats.map((s) => [s.name, s.cards])).toEqual([['alice', cardsOf('9h 8c')], ['bob', cardsOf('Ah Kd')]]);
  });

  it('carries the hero, both boards and the split for a run-twice GG hand', () => {
    const out = parseFile('gg-cash.txt');
    const h = convertAllHands(out.rawHands, out.exportHeroId)[0];
    expect(h.replay.hero).toBe(0);
    expect(h.summary.heroCards).toEqual(cardsOf('Ad Kh'));
    expect(h.replay.setup.seats[0].pos).toBe('BTN');
    expect(boardText(h.replay.board)).toBe('3s 3d Th 7s Kd');
    expect(boardText(h.replay.board2)).toBe('8d 2d 4s 8h 3c');
    expect(h.summary.runTwice).toBe(true);
    expect(h.replay.won).toEqual({ 0: 5595, 5: 5595 });
    expect(h.replay.runResults).toEqual([{ run: 1, won: { 0: 5595 } }, { run: 2, won: { 5: 5595 } }]);
    expect(h.summary.stakes).toBe('$0.25/$0.5');
  });

  it('puts a cash drop in the pot before the first action', () => {
    const out = parseFile('gg-cash.txt');
    const [{ valid, replay }] = convertAllHands(out.rawHands, out.exportHeroId);
    for (const { setup, actions, board } of [replay, decodeReplay(encodeReplay(replay))]) {
      const frames = ReplayEngine.buildReplay(setup, actions, board);
      expect([frames[0].pot, frames.at(-1).pot]).toEqual([575, 11191]);
    }
    const { decisions, net, pot } = screenHand(replay, replay.hero);
    expect([valid, net, pot]).toEqual([true, 287, 11191]);
    expect(decisions.map((d) => d.price.toFixed(1))).toEqual(['30.5', '33.4']);
  });

  it('counts the money of a called All-In or Fold hand from GGPoker', async () => {
    const text = `Poker Hand #AF900001: Hold'em No Limit ($0.25/$0.5) - 2026/03/14 20:01:00
Table 'AFOTest5' 4-max Seat #1 is the button
Seat 1: Hero ($4 in chips)
Seat 2: 1a2b3c4d ($4 in chips)
Seat 3: 5e6f7a8b ($4 in chips)
1a2b3c4d: posts small blind $0.25
5e6f7a8b: posts big blind $0.5
*** HOLE CARDS ***
Dealt to Hero [Ah Ad]
Dealt to 1a2b3c4d
Dealt to 5e6f7a8b
*** PREFLOP ***
Hero: raises $3.5 to $4 and is all-in
1a2b3c4d: folds
5e6f7a8b: calls $3.5 and is all-in
Hero: shows [Ah Ad]
5e6f7a8b: shows [Kh Kd]
*** TURN *** [2c 7d 9h] [3s]
*** RIVER *** [2c 7d 9h 3s] [4d]
*** SHOWDOWN ***
Hero collected $8 from pot
*** SUMMARY ***
Total pot $8.25 | Rake $0.25
Board [2c 7d 9h 3s 4d]
Seat 1: Hero (button) showed [Ah Ad] and won ($8)
Seat 2: 1a2b3c4d (small blind) folded before Flop
Seat 3: 5e6f7a8b (big blind) showed [Kh Kd] and lost`;
    const log = parseHandHistory(text);
    const [hand] = convertAllHands(log.rawHands, 'Hero');
    expect([hand.valid, boardText(hand.replay.board)]).toEqual([true, '2c 7d 9h 3s 4d']);
    for (const heroId of ['Hero', '__all__']) {
      const { rows, report, extras, skipped } = await runScreen({ ...log, heroId });
      expect([rows.length, report.hands.length, skipped]).toEqual([0, 0, 0]);
      expect(extras).toMatchObject([{ handId: 'AF900001', name: 'All-In or Fold hand #AF900001', insight: null, stats: { net: 400, players: 3 } }]);
    }
  });

  it('reads the payouts of each run from its showdown', () => {
    const seats = ['Seat 1: alice ($10 in chips) ', 'Seat 2: bob ($30 in chips) ', 'Seat 3: cam ($30 in chips) '];
    const out = parseHandHistory(hh([
      'bob: posts small blind $0.05', 'cam: posts big blind $0.10', '*** HOLE CARDS ***',
      'alice: raises $9.90 to $10 and is all-in', 'bob: raises $20 to $30 and is all-in', 'cam: calls $29.90 and is all-in',
      '*** FIRST FLOP *** [2c 7d 9h]', '*** FIRST TURN *** [2c 7d 9h] [3s]', '*** FIRST RIVER *** [2c 7d 9h 3s] [4d]',
      '*** SECOND FLOP *** [Qd 8c 5s]', '*** SECOND TURN *** [Qd 8c 5s] [3d]', '*** SECOND RIVER *** [Qd 8c 5s 3d] [4s]',
      '*** FIRST SHOW DOWN ***', 'bob: shows [Ks Kh] (a pair of Kings)', 'cam: shows [Qs Qh] (a pair of Queens)',
      'bob collected $20 from side pot', 'alice: shows [As Ah] (a pair of Aces)', 'alice collected $15 from main pot',
      '*** SECOND SHOW DOWN ***', 'cam: shows [Qs Qh] (three of a kind, Queens)',
      'cam collected $20 from side pot', 'cam collected $15 from main pot',
      '*** SUMMARY ***', 'Total pot $70 Main pot $30. Side pot $40. | Rake $0', 'Hand was run twice',
    ], { seats }));
    const [h] = convertAllHands(out.rawHands, null);
    expect(h.valid).toBe(true);
    expect(h.replay.runResults).toEqual([{ run: 1, won: { 0: 1500, 1: 2000 } }, { run: 2, won: { 2: 3500 } }]);
  });

  it('keeps three boards and their payouts for a GG hand run three times', () => {
    const run = (nth, flop, turn, river) => [`*** ${nth} FLOP *** [${flop}]`, `*** ${nth} TURN *** [${flop}] [${turn}]`, `*** ${nth} RIVER *** [${flop} ${turn}] [${river}]`];
    const out = parseHandHistory(hh([
      'alice: posts small blind $1', 'bob: posts big blind $2', '*** HOLE CARDS ***',
      'alice: raises $98 to $100 and is all-in', 'bob: calls $98 and is all-in', 'alice: shows [As Ah]', 'bob: shows [Ks Kh]',
      ...run('FIRST', '2c 7d 9h', '3s', '4d'), ...run('SECOND', '2d 7h 9c', '3h', '4c'), ...run('THIRD', '5c 6d Jh', '8s', 'Kd'),
      '*** FIRST SHOWDOWN ***', 'alice collected $66.67 from pot', '*** SECOND SHOWDOWN ***', 'alice collected $66.67 from pot',
      '*** THIRD SHOWDOWN ***', 'bob collected $66.66 from pot', '*** SUMMARY ***', 'Total pot $200 | Rake $0',
    ], { head: "Poker Hand #RC1: Hold'em No Limit ($1/$2) - 2026/03/01 10:00:00", seats: ['Seat 1: alice ($100 in chips)', 'Seat 2: bob ($100 in chips)'] }));
    const [h] = convertAllHands(out.rawHands, null);
    expect(h.valid).toBe(true);
    expect([h.replay.board, h.replay.board2, h.replay.board3].map(boardText)).toEqual(['2c 7d 9h 3s 4d', '2d 7h 9c 3h 4c', '5c 6d Jh 8s Kd']);
    expect(h.replay.runResults).toEqual([{ run: 1, won: { 0: 6667 } }, { run: 2, won: { 0: 6667 } }, { run: 3, won: { 1: 6666 } }]);
  });

  it('orders a big-blind ante button-first and leaves chip stakes bare', () => {
    const out = parseFile('gg-tourney.txt');
    const h = convertAllHands(out.rawHands, out.exportHeroId)[0];
    expect(h.replay.setup.seats.map((s) => [s.name, s.pos])).toEqual([
      ['0cc8e142', 'BTN'], ['4f2b9c01', 'SB'], ['Hero', 'BB'], ['a71de55f', 'UTG'],
    ]);
    expect(h.replay.setup.antes).toEqual([0, 0, 600, 0]);
    expect(h.replay.setup.cents).toBe(false);
    expect(h.summary.stakes).toBe('300/600');
    expect(h.replay.hero).toBe(2);
    expect(h.replay.won).toEqual({ 2: 13500 });
  });

  it('pivots a cash hand around whoever was dealt in', () => {
    const rawHands = parseFile('gg-cash.txt').rawHands;
    expect(convertHandsFor(rawHands, 'Hero')).toHaveLength(1);
    expect(convertHandsFor(rawHands, '9e467dd0')[0].replay.hero).toBe(5);
    expect(convertHandsFor(rawHands, 'nobody')).toHaveLength(0);
  });
});

describe('extra, missed and vacant blinds and straddles', () => {
  const seats = ['alice', 'bob', 'cara', 'dan'].map((name, i) => `Seat ${i + 1}: ${name} ($10 in chips)`);
  const blinds = ['bob: posts small blind $0.05', 'cara: posts big blind $0.10'];
  const replayOf = (body, opts) => {
    const [hand] = convertHandsFor(parseHandHistory(hh(body, { seats, ...opts })).rawHands, 'dan');
    expect(hand.valid).toBe(true);
    return hand.replay;
  };
  const nets = (replay) => replay.setup.seats.map((_, i) => analyzeHand(replay, i).net);

  it.each([
    ['an extra big blind', ['dan: posts big blind $0.10'], '$0.35', [25, -5, -10, -10]],
    ['small & big blinds', ['dan: posts small & big blinds $0.15'], '$0.40', [30, -5, -10, -15]],
    ['a missed blind', ['dan: posts missed blind $0.05', 'dan: posts big blind $0.10'], '$0.40', [30, -5, -10, -15]],
  ])('keeps a hand in which %s is checked and folded', async (_, posts, pot, expected) => {
    const body = [...blinds, ...posts, 'dan: checks', 'alice: raises $0.30 to $0.40', 'bob: folds', 'cara: folds', 'dan: folds',
      'Uncalled bet ($0.30) returned to alice', `alice collected ${pot} from pot`];
    const replay = replayOf(body);
    expect(nets(replay)).toEqual(expected);
    expect(analyzeHand(replay, 3)).toMatchObject({ vpip: false, pfr: false });
    const { report } = await runScreen({ ...parseHandHistory(hh(body, { seats })), heroId: 'dan' });
    expect(report.hands.map((h) => h.net)).toEqual([expected[3]]);
  });

  it('gives no credit for the dead part of a post, so a call stays a call', () => {
    const replay = replayOf([...blinds, 'dan: posts small & big blinds $0.15', 'dan: checks', 'alice: raises $0.20 to $0.30',
      'bob: folds', 'cara: folds', 'dan: calls $0.20', '*** FLOP *** [2c 7d Jh]', 'dan: checks', 'alice: bets $0.40', 'dan: folds',
      'Uncalled bet ($0.40) returned to alice', 'alice collected $0.80 from pot']);
    expect(replay.actions[4]).toEqual({ seat: 3, type: 'call', amount: 30, street: 0 });
    expect(analyzeHand(replay, 3)).toMatchObject({ vpip: true, pfr: false, tb: false, net: -35 });
  });

  it.each([
    ['a big blind three cents short', ['bob: posts small blind $0.05', 'cara: posts big blind $0.07 and is all-in'], [37, -5, -7, -25]],
    ['a big blind one cent short', ['bob: posts small blind $0.05', 'cara: posts big blind $0.09 and is all-in'], [39, -5, -9, -25]],
    ['a short small blind', ['bob: posts small blind $0.03 and is all-in', 'cara: posts big blind $0.10'], [38, -3, -10, -25]],
    ['no small blind', ['cara: posts big blind $0.10'], [35, 0, -10, -25]],
    ['both blinds all-in and the small one short', ['bob: posts small blind $0.03 and is all-in', 'cara: posts big blind $0.10 and is all-in'], [38, -3, -10, -25]],
    ['no small blind and a short big blind', ['cara: posts big blind $0.09 and is all-in'], [34, 0, -9, -25]],
  ])('counts only the small blind of a late poster as dead in a limit game with %s', async (_, posts, expected) => {
    // the header names the bets of $0.10 and $0.20, the blinds are $0.05 and $0.10
    const head = "PokerStars Hand #12:  Hold'em Limit ($0.10/$0.20 USD) - 2026/03/14 21:05:11 ET";
    const log = parseHandHistory(hh([...posts, 'dan: posts small & big blinds $0.15', 'dan: raises $0.10 to $0.20', 'alice: calls $0.20',
      `alice collected $0.${expected[0] + 20} from pot`], { head, seats }));
    const nets = [];
    for (const heroId of ['alice', 'bob', 'cara', 'dan']) {
      nets.push(...(await runScreen({ ...log, heroId })).extras.map((r) => r.stats.net + 0));
    }
    expect(nets).toEqual(expected);
  });

  it('treats a second small blind as dead', () => {
    const replay = replayOf([...blinds, 'dan: posts small blind $0.05', 'dan: calls $0.10', 'alice: folds', 'bob: folds', 'cara: checks',
      '*** FLOP *** [2c 7d Jh]', 'cara: checks', 'dan: bets $0.20', 'cara: folds',
      'Uncalled bet ($0.20) returned to dan', 'dan collected $0.30 from pot']);
    expect(analyzeHand(replay, 3)).toMatchObject({ vpip: true, pfr: false, net: 15 });
    expect(replay.setup.seats[3].stack).toBe(1000);
  });

  it('counts neither the straddle nor the first raise over it as extra aggression', () => {
    const body = [...blinds, 'dan: straddle $0.20', 'alice: raises $0.40 to $0.60', 'bob: folds', 'cara: folds', 'dan: folds',
      'Uncalled bet ($0.40) returned to alice', 'alice collected $0.55 from pot'];
    const replay = replayOf(body);
    expect(nets(replay)).toEqual([35, -5, -10, -20]);
    expect(analyzeHand(replay, 0)).toMatchObject({ pfr: true, tbOpp: false, tb: false });
    expect(analyzeHand(replay, 3)).toMatchObject({ vpip: false, pfr: false, agg: 0 });
  });

  it('keeps a hand in which the straddler checks his option', async () => {
    const body = [...blinds, 'dan: straddle $0.20', 'alice: calls $0.20', 'bob: folds', 'cara: folds', 'dan: checks',
      '*** FLOP *** [2c 7d Jh]', 'dan: checks', 'alice: bets $0.30', 'dan: folds',
      'Uncalled bet ($0.30) returned to alice', 'alice collected $0.55 from pot'];
    expect(analyzeHand(replayOf(body), 3)).toMatchObject({ vpip: false, pfr: false, net: -20 });
    const { report } = await runScreen({ ...parseHandHistory(hh(body, { seats })), heroId: 'alice' });
    expect(report.hands.map((h) => h.net)).toEqual([35]);
  });

  it.each([
    ['the big blind straddles', ['cara: straddle $0.20'], 2, ['raises $0.40 to $0.60', '$0.40', '$0.45'], [25, -5, -20, 0]],
    ['one player straddles twice', ['dan: straddle $0.20', 'dan: straddle $0.40'], 3, ['raises $0.40 to $0.80', '$0.40', '$0.95'], [55, -5, -10, -40]],
  ])('reads a straddle line as the seat total when %s', (_, straddles, seat, [raise, back, pot], expected) => {
    const replay = replayOf([...blinds, ...straddles, 'alice: ' + raise, 'bob: folds', 'cara: folds', 'dan: folds',
      `Uncalled bet (${back}) returned to alice`, `alice collected ${pot} from pot`]);
    expect(nets(replay)).toEqual(expected);
    expect(replay.setup.seats.map((s) => s.pos)).toEqual(['BTN', 'SB', 'BB', 'UTG']);
    expect(analyzeHand(replay, seat)).toMatchObject({ vpip: false, pfr: false });
  });

  it('charges the big blind to its poster when the small blind seat is empty', () => {
    const replay = replayOf(['bob: posts big blind $0.10', 'cara: folds', 'dan: folds', 'alice: raises $0.20 to $0.30', 'bob: folds',
      'Uncalled bet ($0.20) returned to alice', 'alice collected $0.20 from pot']);
    expect(nets(replay)).toEqual([10, -10, 0, 0]);
    expect(replay.setup.seats.map((s) => s.pos)).toEqual(['BTN', 'BB', 'UTG', 'CO']);
    expect([replay.setup.sb, replay.setup.bb]).toEqual([5, 10]);
  });

  it('treats a returning small blind as dead when the small blind seat is empty', () => {
    const replay = replayOf(['bob: posts big blind $0.10', 'dan: posts small blind $0.05', 'cara: folds', 'dan: calls $0.10', 'alice: folds',
      'bob: checks', '*** FLOP *** [2c 7d Jh]', 'bob: checks', 'dan: bets $0.20', 'bob: folds',
      'Uncalled bet ($0.20) returned to dan', 'dan collected $0.25 from pot']);
    expect(nets(replay)).toEqual([0, -10, 0, 10]);
    expect(analyzeHand(replay, 3)).toMatchObject({ pos: 'CO', vpip: true, pfr: false });
  });

  it('keeps the small blind seat empty when the ante takes the last chips of another player', () => {
    const head = "PokerStars Hand #9: Tournament #99, $5.00+$0.50 USD Hold'em No Limit - Level V (300/600) - 2026/03/14 21:05:11 ET";
    const chips = seats.map((s) => s.replace('$10', s.includes('alice') ? '100' : '9000'));
    const replay = replayOf([...['alice', 'bob', 'cara', 'dan'].map((name) => name + ': posts the ante 100'), 'bob: posts big blind 600',
      'cara: folds', 'dan: raises 600 to 1200', 'bob: folds', 'Uncalled bet (600) returned to dan', '*** FLOP *** [2c 7d Jh]',
      '*** TURN *** [2c 7d Jh] [3s]', '*** RIVER *** [2c 7d Jh 3s] [4d]', 'dan collected 1200 from side pot', 'alice collected 400 from main pot'],
    { head, seats: chips });
    expect(nets(replay)).toEqual([300, -700, -100, 500]);
    expect(replay.setup.seats.map((s) => s.pos)).toEqual(['BTN', 'BB', 'UTG', 'CO']);
  });

  it('accepts a split pot that lost a cent to rounding', () => {
    const replay = replayOf([...blinds, 'dan: posts missed blind $0.05', 'dan: calls $0.10', 'alice: folds', 'bob: calls $0.05', 'cara: folds',
      '*** FLOP *** [2c 7d Jh]', 'bob: checks', 'dan: checks', '*** TURN *** [2c 7d Jh] [3s]', 'bob: checks', 'dan: checks',
      '*** RIVER *** [2c 7d Jh 3s] [4d]', 'bob: checks', 'dan: checks', 'bob collected $0.17 from pot', 'dan collected $0.17 from pot']);
    expect(nets(replay)).toEqual([0, 7, -10, 2]);
  });

  it.each([
    ['small', 'bob', 'cara: posts big blind 600', ['cara: folds', 'Uncalled bet (600) returned to alice', 'alice collected 1600 from pot']],
    ['big', 'cara', 'bob: posts small blind 300', ['bob: folds', 'Uncalled bet (900) returned to alice', 'alice collected 1000 from pot']],
  ])('still places a %s blind whose last chips went to the ante', (_, short, post, end) => {
    const head = "PokerStars Hand #9: Tournament #99, $5.00+$0.50 USD Hold'em No Limit - Level V (300/600) - 2026/03/14 21:05:11 ET";
    const chips = seats.map((s) => s.replace('$10', s.includes(short) ? '100' : '9000'));
    const antes = ['alice', 'bob', 'cara', 'dan'].map((name) => name + ': posts the ante 100');
    const { setup } = replayOf([...antes, post, 'dan: folds', 'alice: raises 600 to 1200', ...end], { head, seats: chips });
    expect(setup.posts).toBeUndefined();
    expect(setup.seats.map((s) => s.pos)).toEqual(['BTN', 'SB', 'BB', 'UTG']);
  });
});

describe('tournament seats marked as sitting out', () => {
  // blinds 100/200, button in seat 1
  const file = (names, away, body, mark = 'is sitting out') => {
    const head = "PokerStars Hand #9: Tournament #99, $5.00+$0.50 USD Hold'em No Limit - Level IV (100/200) - 2026/03/14 20:00:00 ET";
    const seats = names.map((n, i) => `Seat ${i + 1}: ${n} (3000 in chips)${n === away ? ' ' + mark : ''} `);
    return parseHandHistory(hh(body, { head, seats }));
  };
  const played = (...args) => convertAllHands(file(...args).rawHands, 'hero')[0];
  const five = ['ann', 'bob', 'cat', 'hero', 'dan'];
  const steal = ['bob: posts small blind 100', 'cat: posts big blind 200', '*** HOLE CARDS ***', 'Dealt to hero [7h 2d]',
    'hero: folds', 'dan: raises 200 to 400', 'ann: folds', 'bob: folds', 'cat: folds', 'Uncalled bet (200) returned to dan'];

  it('charges the blind to the absent player, not to the next seat', () => {
    const hand = played(five, 'cat', [...steal, 'dan collected 500 from pot']);
    expect(hand.valid).toBe(true);
    expect(netsOf(hand)).toEqual({ ann: 0, bob: -100, cat: -200, hero: 0, dan: 300 });
    expect(hand.replay.setup.seats[hand.replay.hero].pos).toBe('UTG');
  });

  it('counts the ante of an absent player', () => {
    const hand = played(five, 'ann', [...five.map((n) => n + ': posts the ante 25'), ...steal, 'dan collected 625 from pot']);
    expect(hand.valid).toBe(true);
    expect(hand.replay.setup.ante).toBe(25);
    expect(netsOf(hand)).toEqual({ ann: -25, bob: -125, cat: -225, hero: -25, dan: 400 });
  });

  it('keeps the blind the user loses while away', () => {
    const hand = played(['ann', 'bob', 'hero'], 'hero', ['bob: posts small blind 100', 'hero: posts big blind 200',
      'ann: raises 200 to 400', 'bob: folds', 'hero: folds', 'Uncalled bet (200) returned to ann', 'ann collected 500 from pot']);
    expect(hand.replay.hero).toBe(2);
    expect(netsOf(hand)).toEqual({ ann: 300, bob: -100, hero: -200 });
    // the chips count, the automatic fold is not the user's decision
    expect(screenHand(hand.replay, 2)).toMatchObject({ net: -200, decisions: [] });
    expect(analyzeHand(hand.replay)).toMatchObject({ net: -200, vpip: false, tbOpp: false });
    const folded = played(five, 'hero', [...steal, 'dan collected 500 from pot']);
    expect(screenHand(folded.replay, folded.replay.hero)).toMatchObject({ net: 0, decisions: [] });
  });

  it('counts only the chips of a hand that the site folded for the user', async () => {
    const log = file(five, 'hero', [...five.map((n) => n + ': posts the ante 25'), ...steal, 'dan collected 625 from pot']);
    for (const heroId of ['hero', '__all__']) {
      const { report, extras } = await runScreen({ ...log, heroId });
      expect([report.hands.length, extras.length]).toEqual([0, 1]);
      expect(extras[0]).toMatchObject({ name: 'Hand while away #9', insight: null, stats: { net: -25, players: 5 } });
    }
    const { report, extras } = await runScreen({ ...log, heroId: 'dan' });
    expect([report.hands.map((h) => h.net), extras]).toEqual([[400], []]);
  });

  it.each([['with', ['hero has returned']], ['without', []]])('reviews the hand of a user who comes back and plays it, %s a notice', (_, notice) => {
    const hand = played(['ann', 'hero', 'bob'], 'hero', ['hero: posts small blind 100', 'bob: posts big blind 200', 'ann: folds',
      ...notice, 'hero: raises 400 to 600', 'bob: folds', 'Uncalled bet (400) returned to hero', 'hero collected 400 from pot']);
    expect(netsOf(hand)).toEqual({ ann: 0, hero: 200, bob: -200 });
    expect(screenHand(hand.replay, 1).decisions).toHaveLength(1);
  });

  it('takes a fold after the return as a decision of the user', () => {
    const hand = played(['ann', 'bob', 'hero'], 'hero', ['bob: posts small blind 100', 'hero: posts big blind 200',
      'ann: raises 200 to 400', 'bob: folds', 'hero has returned', 'hero: folds', 'Uncalled bet (200) returned to ann', 'ann collected 500 from pot']);
    expect(screenHand(hand.replay, 2)).toMatchObject({ net: -200, decisions: [{ type: 'fold', call: 200 }] });
    expect(analyzeHand(hand.replay)).toMatchObject({ tbOpp: true, tb: false });
  });

  it('keeps the automatic folds out of an opponent profile', () => {
    const { replay } = played(five, 'cat', [...steal, 'dan collected 500 from pot']);
    const profiles = opponentProfiles([{ id: 'h1', name: 'Hand #1', createdAt: '2026-03-14T21:00:00Z', replay }]);
    expect(profiles.map((p) => [p.name, p.hands])).toEqual([['ann', 1], ['bob', 1], ['dan', 1]]);
    expect(Object.keys(analyzeHand(replay).opp)).toEqual(['ann', 'bob', 'dan']);
  });

  it('leaves out a seat that was just moved in and gets no cards', () => {
    const hand = played(five, 'bob', ['cat: posts small blind 100', 'hero: posts big blind 200', 'dan: raises 200 to 400',
      'ann: folds', 'cat: folds', 'hero: folds', 'Uncalled bet (200) returned to dan', 'dan collected 500 from pot'],
    'out of hand (moved from another table into small blind)');
    expect(hand.valid).toBe(true);
    expect(netsOf(hand)).toEqual({ ann: 0, cat: -100, hero: -200, dan: 300 });
  });
});

it.each(['€', '£', '¥', '₹'])('keeps %s cash amounts labeled through conversion', currency => {
  const text = fs.readFileSync(DIR + 'stars-general.txt', 'utf8').replaceAll('$', currency);
  const { rawHands, heroId } = parseHandHistory(text);
  const [converted] = convertAllHands(rawHands, heroId);
  expect(converted.replay.setup).toMatchObject({ currency, cents: true });
  expect(converted.summary.stakes).toContain(currency);
});

// both all-in for $50, rake $2: 80% of $98 less the fee is $77.61
describe('all-in cash-outs', () => {
  const GG = "Poker Hand #RC55: Hold'em No Limit ($0.5/$1) - 2026/03/14 20:05:00";
  const seats = ['Seat 1: alice ($50 in chips)', 'Seat 2: bob ($50 in chips)'];
  const play = (river, ...lines) => [
    'alice: posts small blind $0.50', 'bob: posts big blind $1', 'Dealt to alice [Ah Ad]',
    'alice: raises $49 to $50 and is all-in', 'bob: calls $49 and is all-in',
    '*** FLOP *** [2c 7d Jh]', '*** TURN *** [2c 7d Jh] [3c]', `*** RIVER *** [2c 7d Jh 3c] [${river}]`,
    ...lines.filter(l => !l.startsWith('Seat')), '*** SUMMARY ***', 'Total pot $100 | Rake $2 ',
    ...(lines.some(l => l.startsWith('Seat')) ? lines.filter(l => l.startsWith('Seat')) : ['Seat 1: alice', 'Seat 2: bob']),
  ];
  const nets = (body, head) => {
    const h = handOf(body, { head, seats });
    return ['alice', 'bob'].map((id) => {
      const { valid, replay } = convertHand(h, id);
      const { net } = analyzeHand(replay);
      expect(screenHand(replay, replay.hero).net).toBe(net);
      return valid && net;
    });
  };

  it('pays a PokerStars player who cashed out and lost', () => {
    expect(nets(play('Ks', 'bob collected $98 from pot', 'alice cashed out the hand for $77.61 | Cash Out Fee $0.79'))).toEqual([2761, 4800]);
  });

  it('keeps a PokerStars hand whose pot was not awarded', () => {
    expect(nets(play('4s', 'alice cashed out the hand for $77.61 | Cash Out Fee $0.79',
      'Seat 1: alice showed [Ah Ad] and won ($98) with a pair of Aces (pot not awarded as player cashed out)',
      'Seat 2: bob showed [Kh Kd] and lost with a pair of Kings'))).toEqual([2761, -5000]);
  });

  it('lets a PokerStars cash-out replace a collected pot', () => {
    expect(nets(play('4s', 'alice collected $98 from pot', 'alice cashed out the hand for $77.61 | Cash Out Fee $0.79'))).toEqual([2761, -5000]);
  });

  it('adds a GG cash-out and subtracts a GG cash-out risk', () => {
    expect(nets(play('Ks', 'alice: Receives Cashout ($77.61)', 'bob collected $98 from pot'), GG)).toEqual([2761, 4800]);
    expect(nets(play('4s', 'alice: Pays Cashout Risk ($20.39)', 'alice collected $98 from pot'), GG)).toEqual([2761, -5000]);
  });

  it('still rejects an unpaid pot without a cash-out', () => {
    expect(convertHand(handOf(play('4s'), { seats }), 'alice').valid).toBe(false);
    const kept = 'Seat 1: alice showed [Ah Ad] and won ($98) with a pair of Aces (pot not awarded as player cashed out)';
    expect(convertHand(handOf(play('4s', kept, 'Seat 2: bob'), { seats }), 'alice').valid).toBe(false);
  });
});

it('counts rupee hands to the hundredth and under their own sign everywhere', async () => {
  const seats = ['hero', 'bob', 'cat'].map((name, i) => `Seat ${i + 1}: ${name} (₹123.45 in chips)`);
  const text = hh([
    'bob: posts small blind ₹2.50', 'cat: posts big blind ₹5', 'hero: raises ₹10 to ₹15', 'bob: folds', 'cat: folds',
    'Uncalled bet (₹10) returned to hero', 'hero collected ₹12.50 from pot', '*** SUMMARY ***', 'Total pot ₹12.50 | Rake ₹0',
  ], { head: "PokerStars Hand #103:  Hold'em No Limit (₹2.50/₹5 INR) - 2026/03/14 20:00:00 ET", seats });
  const { report } = await runScreen({ ...parseHandHistory(text), heroId: 'hero' });
  const [{ replay, net, unit }] = report.hands;
  expect([net, unit, replay.setup.seats[0].stack]).toEqual([750, '₹', 12345]);
  expect(replay.setup.seats.map((_, i) => analyzeHand(replay, i).net)).toEqual([750, -250, -500]);
  const rows = [{ id: 'a', stats: analyzeHand(replay) }, { id: 'b', stats: { ...analyzeHand(replay), currency: undefined } }];
  expect(resultUnits(rows)).toEqual(['$', '₹']);
  expect(aggregate(rows, '₹')).toMatchObject({ hands: 1, net: 750 });
  expect(decodeReplay(encodeReplay(replay)).setup.currency).toBe('₹');
});
