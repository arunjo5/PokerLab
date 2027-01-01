import { describe, it, expect } from 'vitest';
import { parsePokerNowCsv, parseCsv, isPokerNowCsv, cardCode } from './pokernowCsv.js';
import { convertHandsFor, convertAllHands } from './pokernowImport.js';
import { analyzeHand, sessionLabel, sessionName, cleanSessionLabel } from './sessionStats.js';
import { ReplayEngine } from './replayerEngine.js';
import { runScreen } from './sessionScreenWorker.js';
import { unitFor } from './reviewSession.js';

const card = (s) => ({ v: s[0], s: s[1] });

// EV codes: CHECK 0, POST_BB 2, POST_SB 3, CALL 7, BET_RAISE 8, DEAL 9, WIN 10, FOLD 11, SHOW 12, END 15, UNCALLED 16
const END = { type: 15 };

const q = (s) => '"' + s.replace(/"/g, '""') + '"';
const AT = '2026-09-15T18:44:06.093Z';

// entries go in play order; the file is written the way PokerNow downloads it —
// newest first, with `order` ascending in play order
function csvLog(entries, { order = true, arrange } = {}) {
  const rows = entries.map((e, i) => (order ? [q(e), AT, String(100 + i)] : [q(e), AT]));
  const body = arrange ? arrange(rows) : [...rows].reverse();
  return [order ? 'entry,at,order' : 'entry,at', ...body.map((r) => r.join(','))].join('\n') + '\n';
}
const parseEntries = (entries, opts) => parsePokerNowCsv(csvLog(entries, opts));

const TIM_BTN = '-- starting hand #7 (id: h7)  No Limit Texas Hold\'em (dealer: "tim @ t1") --';
const STACKS = 'Player stacks: #1 "tim @ t1" (5000) | #2 "bob @ b2" (3000)';

const wrap = (mid, head = TIM_BTN, stacks = STACKS) =>
  [head, ...(stacks ? [stacks] : []), ...mid, `-- ending hand #${head.match(/#(\d+)/)[1]} --`];
const handOf = (mid, head, stacks) => parseEntries(wrap(mid, head, stacks)).rawHands[0];
const payloads = (mid, head, stacks) => handOf(mid, head, stacks).events.map((e) => e.payload);

describe('parseCsv', () => {
  it('reads quoted fields with doubled quotes and embedded commas', () => {
    expect(parseCsv('entry,at\n"say ""hi"", ok",1')).toEqual([['entry', 'at'], ['say "hi", ok', '1']]);
  });

  it('accepts CRLF endings and swallows the trailing newline', () => {
    expect(parseCsv('a,b\r\nc,d\r\n')).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('keeps a newline inside a quoted field', () => {
    expect(parseCsv('a,b\n"line1\nline2",d')).toEqual([['a', 'b'], ['line1\nline2', 'd']]);
  });
});

describe('isPokerNowCsv', () => {
  it('accepts the entry header past a BOM, leading whitespace, or odd case', () => {
    expect(isPokerNowCsv('entry,at,order\n')).toBe(true);
    expect(isPokerNowCsv('﻿entry,at,order')).toBe(true);
    expect(isPokerNowCsv('  \n entry,at')).toBe(true);
    expect(isPokerNowCsv('ENTRY,At,Order')).toBe(true);
  });

  it('rejects JSON and random text', () => {
    expect(isPokerNowCsv('{"hands":[]}')).toBe(false);
    expect(isPokerNowCsv('hello world')).toBe(false);
    expect(isPokerNowCsv('at,order,entries')).toBe(false);
  });

  it('finds the entry column wherever it sits, quoted or not', () => {
    expect(isPokerNowCsv('at,order,entry')).toBe(true);
    expect(isPokerNowCsv('"entry","at","order"\n"x",1,2')).toBe(true);
  });
});

describe('cardCode', () => {
  it('maps rank and suit, with 10 as T', () => {
    expect(['10♥', 'A♣', 'K♦', '10♠', '2♠'].map(cardCode)).toEqual(['Th', 'Ac', 'Kd', 'Ts', '2s']);
  });

  it('returns null for anything that is not a card', () => {
    expect(['1♥', 'X♥', '10x', 'Q', '', 'a♣'].map(cardCode)).toEqual([null, null, null, null, null, null]);
  });
});

// two hands back to back; the first carries blinds so the two differ in event count
const TWO_HANDS = [
  '-- starting hand #1 (id: h1)  No Limit Texas Hold\'em (dealer: "tim @ t1") --',
  STACKS,
  '"tim @ t1" posts a small blind of 10',
  '"bob @ b2" posts a big blind of 20',
  '-- ending hand #1 --',
  '-- starting hand #2 (id: h2)  No Limit Texas Hold\'em (dealer: "bob @ b2") --',
  STACKS,
  '-- ending hand #2 --',
];
const shape = (out) => out.rawHands.map((h) => [h.number, h.events.length]);

describe('row ordering', () => {
  it('sorts by the order column however the rows are laid out', () => {
    const shuffle = (r) => [r[3], r[0], r[7], r[5], r[2], r[6], r[1], r[4]];
    expect(shape(parseEntries(TWO_HANDS, { arrange: shuffle }))).toEqual([['1', 3], ['2', 1]]);
  });

  it('falls back to reversed file order without an order column', () => {
    expect(shape(parseEntries(TWO_HANDS, { order: false }))).toEqual([['1', 3], ['2', 1]]);
  });

  it('falls back to reversed file order when order is non-numeric', () => {
    const text = csvLog(TWO_HANDS).replace(/,10\d$/gm, ',later');
    expect(shape(parsePokerNowCsv(text))).toEqual([['1', 3], ['2', 1]]);
  });

  it.each([
    ['newest first', rows => rows.reverse()],
    ['oldest first', rows => rows],
  ])('keeps the sequence of a log saved %s with a rounded order column', (_, arrange) => {
    const rows = TWO_HANDS.map((e, i) => [q(e), `2026-09-15T18:44:0${i}.000Z`, '1.7895E+14'].join(','));
    expect(shape(parsePokerNowCsv(['entry,at,order', ...arrange(rows)].join('\r\n')))).toEqual([['1', 3], ['2', 1]]);
  });

  it('reads two exports joined into one file, the older one first', () => {
    const rows = TWO_HANDS.map((e, i) => [q(e), `2026-09-15T18:44:0${i}.000Z`, String(100 + i)].join(','));
    const part = (from, to) => ['entry,at,order', ...rows.slice(from, to).reverse()];
    expect(shape(parsePokerNowCsv([...part(0, 5), ...part(5)].join('\n')))).toEqual([['2', 1], ['1', 3]]);
  });
});

describe('hands in time', () => {
  // one row a minute, newest first, two hands of four rows
  const rows = ['#1', '#2'].flatMap(n => wrap(['"tim @ t1" folds'], TIM_BTN.replace('#7', n)))
    .map((e, i) => [q(e), `2026-05-14T20:0${i}:00.000Z`, 100 + i]);
  const read = list => parsePokerNowCsv(['entry,at,order', ...list.map(r => r.join(',')).reverse()].join('\n')).rawHands;

  it('dates every hand by its first line', () => {
    expect(read(rows).map(h => [h.number, h.at])).toEqual([['1', '2026-05-14T20:00:00.000Z'], ['2', '2026-05-14T20:04:00.000Z']]);
  });

  it('goes by the rows of the file as soon as one order value is unusable', () => {
    const damaged = rows.map(([e, at, order]) => [e, at, order === 103 ? 'x' : 300 - order]);
    expect(read(damaged).map(h => [h.number, h.events.length])).toEqual([['1', 2], ['2', 2]]);
  });
});

describe('parsePokerNowCsv guards', () => {
  it('throws NOT_POKERNOW on an empty file', () => {
    expect(() => parsePokerNowCsv('')).toThrow('NOT_POKERNOW');
  });

  it('throws NOT_POKERNOW on a header with no entry column', () => {
    expect(() => parsePokerNowCsv('at,order\n"x",1\n')).toThrow('NOT_POKERNOW');
  });

  it('returns nothing for a log with no hands', () => {
    const out = parseEntries([
      'The player "tim @ t1" requested a seat.',
      'The admin approved the player "tim @ t1" participation with a stack of 5000.',
    ]);
    expect(out).toEqual({ exportHeroId: null, players: [], rawHands: [] });
  });

  it('leaves a hand with no stacks line seatless', () => {
    const out = parseEntries(wrap(['"tim @ t1" posts a small blind of 10'], TIM_BTN, null));
    expect(out.rawHands[0].players).toEqual([]);
    expect(out.rawHands[0].events.map((e) => e.payload)).toEqual([END]);
    expect(out.players).toEqual([]);
  });
});

describe('event lines', () => {
  it('keeps a straddle separate from voluntary raises', () => {
    expect(payloads(['"tim @ t1" posts a straddle of 40'])).toEqual([{ type: 'straddle', seat: 1, value: 40 }, END]);
  });

  it('records an ante on the hand without an event', () => {
    const h = handOf(['"tim @ t1" posts an ante of 5']);
    expect(h.ante).toBe(5);
    expect(h.events.map((e) => e.payload)).toEqual([END]);
  });

  it('parses the "and go all in" phrasings by their verb', () => {
    expect(payloads([
      '"tim @ t1" calls 1640 and go all in',
      '"bob @ b2" raises to 1640 and go all in',
      '"tim @ t1" bets 300 and go all in',
    ])).toEqual([
      { type: 7, seat: 1, value: 1640 },
      { type: 8, seat: 2, value: 1640 },
      { type: 8, seat: 1, value: 300 },
      END,
    ]);
  });

  it('drops a single-card show', () => {
    expect(payloads(['"bob @ b2" shows a Q♣.'])).toEqual([END]);
    expect(payloads(['"bob @ b2" shows a Q♣, 7♦.'])).toEqual([{ type: 12, seat: 2, cards: ['Qc', '7d'] }, END]);
  });

  it('joins hole cards shown one at a time, also across the end marker', () => {
    const shows = ['"bob @ b2" shows a Q♣.', '"bob @ b2" shows a 7♦.'];
    const show = { type: 12, seat: 2, cards: ['Qc', '7d'] };
    expect(payloads(shows)).toEqual([show, END]);
    expect(payloads([shows[0], shows[0]])).toEqual([END]);
    const { exportHeroId, rawHands } = parseEntries([...wrap(['Your hand is 7♦, Q♣', shows[0]]), shows[1]]);
    expect(rawHands[0].events.map(e => e.payload)).toEqual([END, show]);
    expect(exportHeroId).toBe('b2');
  });

  it('identifies the owner from a two-card reveal without an article or period', () => {
    const entries = wrap(['Your hand is 7♦, Q♣', '"bob @ b2" shows Q♣, 7♦']);
    expect(parseEntries(entries).exportHeroId).toBe('b2');
  });

  it('keeps voluntary reveals after the end marker with the completed hand only', () => {
    const { exportHeroId, rawHands } = parseEntries([
      ...wrap(['Your hand is 10♦, Q♣']),
      '"bob @ b2" shows a Q♣, 10♦.', '"tim @ t1" shows a A♣.', '"bob @ b2" posts a big blind of 20',
      ...wrap([], TIM_BTN.replace('#7', '#8')),
    ]);
    expect(exportHeroId).toBe('b2');
    expect(rawHands[0].events.map(e => e.payload)).toEqual([END, { type: 12, seat: 2, cards: ['Qc', 'Td'] }]);
    expect(rawHands[1].events.map(e => e.payload)).toEqual([END]);
  });

  it('adds a 7-2 bounty paid after the end marker to the net but not to the pot', async () => {
    const log = parseEntries([
      ...wrap([
        '"bob @ b2" posts a small blind of 0.50', '"cam @ c3" posts a big blind of 1.00',
        '"tim @ t1" raises to 3.00', '"bob @ b2" folds', '"cam @ c3" folds',
        'Uncalled bet of 2.00 returned to "tim @ t1"', '"tim @ t1" collected 2.50 from pot',
      ], TIM_BTN, 'Player stacks: #1 "tim @ t1" (50.00) | #2 "bob @ b2" (50.00) | #3 "cam @ c3" (50.00)'),
      '"tim @ t1" shows a 7♥, 2♣.', '"bob @ b2" paid 1.00 for the 7-2 bounty to "tim @ t1"',
      '"cam @ c3" paid 1.00 for the 7-2 bounty to "tim @ t1"', '"tim @ t1" collected 2.00 from the 7-2 bounty',
    ]);
    for (const [heroId, net] of [['t1', 350], ['b2', -150], ['c3', -200]]) {
      const { report } = await runScreen({ ...log, heroId });
      expect(report.hands).toMatchObject([{ net, pot: 250, replay: { won: { 0: 250 } } }]);
      expect(analyzeHand(report.hands[0].replay)).toMatchObject({ net, pot: 250 });
    }
  });

  it('takes the owner from the matching cards, not from whoever shows first', () => {
    const shown = cards => parseEntries(wrap(['Your hand is 7♦, Q♣', `"tim @ t1" shows a ${cards}.`, '"bob @ b2" shows a Q♣, 7♦.']));
    for (const cards of ['A♣, A♠', '7♥, Q♠']) expect(shown(cards).exportHeroId).toBe('b2');
    expect(shown('7♥, Q♠').rawHands[0].players.map(p => p.hand)).toEqual([undefined, ['7d', 'Qc']]);
  });

  it('adds a late reveal to the hand that has just ended', () => {
    const { rawHands } = parseEntries(['"tim @ t1" shows a A♣, A♠.', ...wrap([]), ...wrap([], TIM_BTN.replace('#7', '#8')), '"bob @ b2" shows a Q♣, 7♦.']);
    expect(rawHands.map(h => h.events.length)).toEqual([1, 2]);
  });

  it('tags the second runout with run 2', () => {
    expect(payloads([
      'Flop:  [2♣, 7♦, 9♥]',
      'Flop (second run):  [2♣, 7♦, 9♥]',
      'Turn: 2♣, 7♦, 9♥ [3♠]',
      'Turn (second run): 2♣, 7♦, 9♥ [4♦]',
      'River: 2♣, 7♦, 9♥, 3♠ [5♦]',
      'River (second run): 2♣, 7♦, 9♥, 4♦ [K♥]',
    ])).toEqual([
      { type: 9, cards: ['2c', '7d', '9h'], turn: 1, run: 1 },
      { type: 9, cards: ['2c', '7d', '9h'], turn: 1, run: 2 },
      { type: 9, cards: ['3s'], turn: 2, run: 1 },
      { type: 9, cards: ['4d'], turn: 2, run: 2 },
      { type: 9, cards: ['5d'], turn: 3, run: 1 },
      { type: 9, cards: ['Kh'], turn: 3, run: 2 },
      END,
    ]);
  });

  it('keeps the run of each payout', () => {
    const { rawHands } = parseEntries(wrap([
      '"bob @ b2" posts a small blind of 0.05', '"cam @ c3" posts a big blind of 0.10',
      '"tim @ t1" raises to 10.10 and go all in', '"bob @ b2" folds', '"cam @ c3" calls 10.10 and go all in',
      '"tim @ t1" shows a A♠, A♥.', '"cam @ c3" shows a Q♠, Q♥.',
      'Flop:  [2♣, 7♦, 9♥]', 'Turn: 2♣, 7♦, 9♥ [3♠]', 'River: 2♣, 7♦, 9♥, 3♠ [4♦]',
      'Flop (second run):  [Q♦, 8♣, 5♠]', 'Turn (second run): Q♦, 8♣, 5♠ [3♦]', 'River (second run): Q♦, 8♣, 5♠, 3♦ [4♠]',
      '"tim @ t1" collected 10.13 from pot with Pair, A\'s (combination: A♠, A♥, 9♥, 7♦, 4♦)',
      '"cam @ c3" collected 10.12 from pot with Three of a Kind, Q\'s on the second run  (combination: Q♦, Q♠, Q♥, 8♣, 5♠)',
    ], TIM_BTN, 'Player stacks: #1 "tim @ t1" (10.10) | #2 "bob @ b2" (10.10) | #3 "cam @ c3" (10.10)'));
    const [hand] = convertHandsFor(rawHands, 't1');
    expect(hand.valid).toBe(true);
    expect(hand.replay.runResults).toEqual([{ run: 1, won: { 0: 1013 } }, { run: 2, won: { 2: 1012 } }]);
  });

  it('refuses a hand whose board has damaged suits', () => {
    const hand = board => convertHandsFor([handOf([
      '"tim @ t1" posts a small blind of 10', '"bob @ b2" posts a big blind of 20', '"tim @ t1" calls 20', '"bob @ b2" checks',
      board, '"bob @ b2" checks', '"tim @ t1" checks', '"bob @ b2" collected 40 from pot',
    ])], 't1')[0].valid;
    expect(hand('Flop:  [2♣, 7♦, 9♥]')).toBe(true);
    expect(hand('Flop:  [2â™£, 7â™¦, 9â™¥]')).toBe(false);
  });

  it('ignores actions from players who are not in the stacks line', () => {
    expect(payloads(['"zed @ z9" bets 500', '"zed @ z9" folds', 'Uncalled bet of 500 returned to "zed @ z9"'])).toEqual([END]);
  });

  it('ignores join, quit and admin chatter', () => {
    expect(payloads([
      'The player "tim @ t1" joined the game with a stack of 5000.',
      'The player "bob @ b2" quits the game with a stack of 0.',
      'The admin "tim @ t1" enqueued the game stop on next hand.',
      'The admin approved the player "bob @ b2" participation with a stack of 3000.',
    ])).toEqual([END]);
  });

  it('gives a dealer who never sat down seat -1', () => {
    const head = '-- starting hand #1 (id: h1)  No Limit Texas Hold\'em (dealer: "zed @ z9") --';
    expect(handOf([], head).dealerSeat).toBe(-1);
  });

  it('marks an Omaha hand plo and keeps it out of the roster and the converter', () => {
    const head = '-- starting hand #4 (id: h4)  Pot Limit Omaha Hi (dealer: "tim @ t1") --';
    const out = parseEntries(wrap([], head));
    expect(out.rawHands[0].gameType).toBe('plo');
    expect(out.players).toEqual([]);
    expect(convertAllHands(out.rawHands, 't1')).toHaveLength(0);
  });

  it('counts roster hands per id and keeps the most-used name', () => {
    const seats = (a, b) => `Player stacks: #1 "${a}" (5000) | #2 "${b}" (3000)`;
    const out = parseEntries([
      '-- starting hand #1 (id: h1)  No Limit Texas Hold\'em (dealer: "tim @ t1") --',
      seats('tim @ t1', 'bob @ b2'), '-- ending hand #1 --',
      '-- starting hand #2 (id: h2)  No Limit Texas Hold\'em (dealer: "tim @ t1") --',
      seats('timmy @ t1', 'bob @ b2'), '-- ending hand #2 --',
      '-- starting hand #3 (id: h3)  No Limit Texas Hold\'em (dealer: "tim @ t1") --',
      seats('tim @ t1', 'cat @ c3'), '-- ending hand #3 --',
    ]);
    expect(out.players).toEqual([
      { id: 't1', name: 'tim', count: 3 },
      { id: 'b2', name: 'bob', count: 2 },
      { id: 'c3', name: 'cat', count: 1 },
    ]);
  });
});

describe('a guest who signs in during the game', () => {
  const change = 'The player "ann @ u9" changed the ID from g1 to u9 because authenticated login.';
  const head = (n, id) => `-- starting hand #${n} (id: h${n})  No Limit Texas Hold'em (dealer: "ann @ ${id}") --`;
  const stacks = id => `Player stacks: #1 "ann @ ${id}" (5000) | #2 "bob @ b2" (3000)`;
  const steal = (n, id, mid = [], later = id) => wrap([
    `"ann @ ${id}" posts a small blind of 10`, '"bob @ b2" posts a big blind of 20', ...mid,
    `"ann @ ${later}" raises to 60`, '"bob @ b2" folds',
    `Uncalled bet of 40 returned to "ann @ ${later}"`, `"ann @ ${later}" collected 40 from pot`,
  ], head(n, id), stacks(id));
  const results = (log, id) => convertHandsFor(log.rawHands, id).map(h => [h.number, h.valid, h.replay.hero, analyzeHand(h.replay).net]);

  it('stays one player under the new ID', () => {
    const log = parseEntries([...steal(1, 'g1'), ...steal(2, 'g1'), change, ...steal(3, 'u9')]);
    expect(log.players).toEqual([{ id: 'u9', name: 'ann', count: 3 }, { id: 'b2', name: 'bob', count: 3 }]);
    expect(results(log, 'u9')).toEqual([[1, true, 0, 20], [2, true, 0, 20], [3, true, 0, 20]]);
  });

  it.each(['u9', 'g1'])('keeps the seat when the ID changes in the middle of a hand and %s acts later', id => {
    const log = parseEntries(steal(1, 'g1', [change], id));
    expect(log.rawHands[0].dealerSeat).toBe(1);
    expect(results(log, 'u9')).toEqual([[1, true, 0, 20]]);
  });

  it('joins a guest ID that comes back after signing in', () => {
    const log = parseEntries([...steal(1, 'g1'), change, ...steal(2, 'u9'), ...steal(3, 'g1'), change]);
    expect(log.players.map(p => [p.id, p.count])).toEqual([['u9', 3], ['b2', 3]]);
  });

  it('remembers under the new ID that the guest showed other cards than the log owner', () => {
    const mine = 'Your hand is J♠, 5♥';
    const log = parseEntries([...steal(1, 'g1', [mine, '"ann @ g1" shows a K♠.']), change, ...steal(2, 'u9', [mine])]);
    expect(convertHandsFor(log.rawHands, 'u9').map(h => h.summary.heroCards)).toEqual([null, null]);
    expect(convertHandsFor(log.rawHands, 'b2').map(h => h.summary.heroCards)).toEqual([[card('Js'), card('5h')], [card('Js'), card('5h')]]);
  });

  it('leaves two IDs apart that were dealt into the same hand', () => {
    const both = stacks('g1') + ' | #3 "ann @ u9" (4000)';
    const log = parseEntries([...wrap([], head(1, 'g1'), both), change, ...steal(2, 'u9')]);
    expect(log.players.map(p => [p.id, p.count])).toEqual([['u9', 2], ['b2', 2], ['g1', 1]]);
  });
});

describe('PokerNow CSV forced posts', () => {
  const four = STACKS + ' | #3 "cam @ c3" (4000) | #4 "dee @ d4" (6000)';
  const blinds = ['"bob @ b2" posts a small blind of 100', '"cam @ c3" posts a big blind of 200'];
  const parse = lines => parseEntries(wrap(lines, TIM_BTN, four));
  const nets = replay => replay.setup.seats.map((_, i) => analyzeHand(replay, i).net);

  it.each([
    ['a dead blind', 'a live blind'],
    ['a dead small blind', 'an extra big blind'],
    ['a missed small blind', 'a missed big blind'],
    ['a missing small blind', 'a missed big blind'],
    ['a missing small blind', 'a big blind'],
  ])('charges %s and %s once without counting a voluntary action', async (dead, live) => {
    const log = parse([
      ...blinds, `"dee @ d4" posts ${dead} of 100`, `"dee @ d4" posts ${live} of 200`,
      '"dee @ d4" folds', '"tim @ t1" raises to 500', '"bob @ b2" folds', '"cam @ c3" folds',
      'Uncalled bet of 300 returned to "tim @ t1"', '"tim @ t1" collected 800 from pot',
    ]);
    const { report, skipped } = await runScreen({ ...log, heroId: 'd4' });
    expect(skipped).toBe(0);
    expect(report.hands.map(h => h.net)).toEqual([-300]);
    const replay = report.hands[0].replay;
    expect(nets(replay)).toEqual([600, -100, -200, -300]);
    expect(analyzeHand(replay)).toMatchObject({ vpip: false, pfr: false });
    const state = ReplayEngine.initState(replay.setup);
    expect(state.stacks[3]).toBe(5700);
    expect(state.streetContrib[3]).toBe(200);
    expect(state.toCall).toBe(200);
  });

  it('locates the last occupied seat before the blinds when the dealer is absent', () => {
    const head = '-- starting hand #3 (id: h3)  No Limit Texas Hold\'em --';
    expect(handOf(blinds, head, four).dealerSeat).toBe(1);
    expect(handOf([blinds[1]], head, four).dealerSeat).toBe(2);
    expect(handOf(['"tim @ t1" posts a small blind of 100'], head, STACKS).dealerSeat).toBe(1);
  });

  it('keeps a dead button on the last small blind seat when a new player sits beside it', () => {
    const game = '  No Limit Texas Hold\'em ';
    const table = names => 'Player stacks: ' + Object.entries(names).map(([seat, n]) => `#${seat} "${n} @ ${n}1" (5000)`).join(' | ');
    const sb = n => `"${n} @ ${n}1" posts a small blind of 100`, bb = n => `"${n} @ ${n}1" posts a big blind of 200`;
    // cam leaves after hand 1, so hand 2 has no small blind. eve leaves after hand 3.
    const { rawHands } = parseEntries([
      ...wrap([sb('bob'), bb('cam')], `-- starting hand #1 (id: a)${game}(dealer: "ann @ ann1") --`, table({ 2: 'ann', 4: 'bob', 6: 'cam', 9: 'eve' })),
      ...wrap([bb('eve')], `-- starting hand #2 (id: b)${game}(dealer: "bob @ bob1") --`, table({ 2: 'ann', 4: 'bob', 9: 'eve' })),
      ...wrap([
        sb('eve'), bb('ann'), '"bob @ bob1" folds', '"dee @ dee1" calls 200', '"eve @ eve1" folds', '"ann @ ann1" checks', 'Flop:  [2♣, 7♦, 9♥]',
        '"dee @ dee1" bets 300', '"ann @ ann1" folds', 'Uncalled bet of 300 returned to "dee @ dee1"', '"dee @ dee1" collected 500 from pot',
      ], `-- starting hand #3 (id: c)${game}(dead button) --`, table({ 2: 'ann', 4: 'bob', 7: 'dee', 9: 'eve' })),
      ...wrap([sb('ann'), bb('bob')], `-- starting hand #4 (id: d)${game}(dead button) --`, table({ 1: 'gus', 2: 'ann', 4: 'bob', 7: 'dee' })),
    ]);
    expect(rawHands.map(h => h.dealerSeat)).toEqual([2, 4, 6, 9]);
    const [hand] = convertHandsFor(rawHands.slice(2), 'dee1');
    const { setup, actions, board, hero } = hand.replay;
    expect(hand.valid).toBe(true);
    expect(ReplayEngine.buildReplay(setup, actions, board).find(f => f.kind === 'deal').nextSeat).toBe(hero);
  });

  it('keeps the named dealer when a new player sits between him and the first blind', () => {
    expect(handOf([blinds[1]], TIM_BTN, four).dealerSeat).toBe(1);
  });

  it('matches the JSON replay when the small blind also posts missing blinds', () => {
    const csv = handOf([
      '"bob @ b2" posts a small blind of 2.00', '"cam @ c3" posts a big blind of 5.00',
      '"bob @ b2" posts a missing small blind of 2.00', '"bob @ b2" posts a missed big blind of 5.00',
      '"tim @ t1" raises to 15.00', '"bob @ b2" folds', '"cam @ c3" folds',
      'Uncalled bet of 10.00 returned to "tim @ t1"', '"tim @ t1" collected 17.00 from pot',
    ], TIM_BTN, 'Player stacks: #1 "tim @ t1" (50.00) | #2 "bob @ b2" (30.00) | #3 "cam @ c3" (40.00)');
    // PokerNow JSON has already removed the dead amount from the stack.
    const json = {
      ...csv, stackBeforeDead: false,
      players: csv.players.map(p => p.id === 'b2' ? { ...p, stack: 2800 } : p),
    };
    const [hand, other] = convertHandsFor([csv, json], 'b2');
    expect(hand.valid && other.valid).toBe(true);
    expect(hand.replay).toEqual(other.replay);
    expect(nets(hand.replay)).toEqual([1200, -700, -500]);
    expect(ReplayEngine.initState(hand.replay.setup).stacks[1]).toBe(2300);
  });

  it('attributes a vacant small blind and an equal dead post to the right players even when the total balances', () => {
    const { rawHands } = parse([
      '"bob @ b2" posts a big blind of 200', '"dee @ d4" posts a dead blind of 100',
      '"cam @ c3" folds', '"dee @ d4" folds', '"tim @ t1" raises to 500', '"bob @ b2" folds',
      'Uncalled bet of 300 returned to "tim @ t1"', '"tim @ t1" collected 500 from pot',
    ]);
    const [hand] = convertHandsFor(rawHands, 'b2');
    expect(hand.valid).toBe(true);
    expect(analyzeHand(hand.replay)).toMatchObject({ pos: 'BB', net: -200 });
    expect(nets(hand.replay)).toEqual([300, -200, 0, -100]);
  });

  it('keeps the big blind and the straddle distinct in the replay and preflop stats', () => {
    const { rawHands } = parse([
      ...blinds, '"dee @ d4" posts a straddle of 400', '"tim @ t1" folds', '"bob @ b2" folds',
      '"cam @ c3" folds', 'Uncalled bet of 200 returned to "dee @ d4"', '"dee @ d4" collected 500 from pot',
    ]);
    const [hand] = convertHandsFor(rawHands, 'd4');
    expect(hand.valid).toBe(true);
    expect(ReplayEngine.initState(hand.replay.setup)).toMatchObject({ toCall: 400, nextSeat: 0 });
    expect(analyzeHand(hand.replay)).toMatchObject({ bb: 200, vpip: false, pfr: false, net: 300 });
    expect(analyzeHand(hand.replay, 0).tbOpp).toBe(false);
  });

  it('preserves the blind level across a missing SB without adding chips or carrying old stakes into a new level', () => {
    const { rawHands } = parseEntries([
      ...wrap(blinds, TIM_BTN, four),
      ...wrap(['"bob @ b2" posts a big blind of 200'], TIM_BTN, four),
      ...wrap(['"bob @ b2" posts a big blind of 500'], TIM_BTN, four),
      ...wrap(['"bob @ b2" posts a small blind of 200', '"cam @ c3" posts a big blind of 500'], TIM_BTN, four),
    ]);
    expect(rawHands.map(h => [h.smallBlind, h.bigBlind])).toEqual([[100, 200], [100, 200], [0, 500], [200, 500]]);
    expect(rawHands[1].events.map(e => e.payload)).toEqual([{ type: 2, seat: 2, value: 200 }, END]);
  });

  it('charges the full ante when the last player to post is all-in for less', () => {
    const { rawHands } = parseEntries(wrap([
      '"tim @ t1" posts an ante of 10', '"bob @ b2" posts an ante of 10', '"cam @ c3" posts an ante of 10',
      '"dee @ d4" posts an ante of 6 and go all in', ...blinds, '"tim @ t1" folds', '"bob @ b2" folds',
      'Uncalled bet of 100 returned to "cam @ c3"', '"dee @ d4" collected 24 from pot', '"cam @ c3" collected 212 from pot',
    ], TIM_BTN, four.replace('(6000)', '(6)')));
    const [hand] = convertHandsFor(rawHands, 'c3');
    expect([rawHands[0].ante, hand.valid]).toEqual([10, true]);
    expect(nets(hand.replay)).toEqual([-10, -110, 102, 18]);
  });

  it('uses one scale for the whole file when cash values have decimal places', () => {
    const { rawHands } = parseEntries([
      ...wrap(['"tim @ t1" posts a small blind of 1', '"bob @ b2" posts a big blind of 2']),
      ...wrap([
        '"tim @ t1" posts a small blind of 0.50', '"bob @ b2" posts a big blind of 1',
        '"tim @ t1" raises to 2.51', '"bob @ b2" folds',
        'Uncalled bet of 1.51 returned to "tim @ t1"', '"tim @ t1" collected 2 from pot',
      ], TIM_BTN, STACKS.replace('5000', '50.01').replace('3000', '30')),
    ]);
    expect(rawHands[0].bigBlind).toBe(200);
    expect(rawHands[1].players.map(p => p.stack)).toEqual([5001, 3000]);
    expect(rawHands[1].events.map(e => e.payload.value).filter(v => v != null)).toEqual([50, 100, 251, 151, 200]);
    const [hand] = convertHandsFor(rawHands.slice(1), 't1');
    expect(hand.valid).toBe(true);
    expect(nets(hand.replay)).toEqual([100, -100]);
  });

  it('reads a log without decimals as whole chips and one with decimals as cash', () => {
    const lines = amount => wrap([
      `"tim @ t1" posts a small blind of ${amount(10)}`, `"bob @ b2" posts a big blind of ${amount(20)}`,
      `"tim @ t1" raises to ${amount(60)}`, '"bob @ b2" folds',
      `Uncalled bet of ${amount(40)} returned to "tim @ t1"`, `"tim @ t1" collected ${amount(40)} from pot`,
    ], TIM_BTN, `Player stacks: #1 "tim @ t1" (${amount(5000)}) | #2 "bob @ b2" (${amount(3000)})`);
    const read = amount => {
      const [hand] = convertHandsFor(parseEntries(lines(amount)).rawHands, 't1');
      return [unitFor(hand.replay), hand.summary.stakes, hand.replay.setup.seats[0].stack, analyzeHand(hand.replay).net];
    };
    expect(read(String)).toEqual(['chips', '10/20', 5000, 20]);
    expect(read(n => (n / 100).toFixed(2))).toEqual(['$', '$0.1/$0.2', 5000, 20]);
  });

  it.each([
    ['a stack', ['10.50', 10, 10], []],
    ['a bet', [10, 10, 10], ['"tim @ t1" raises to 4.50']],
    ['an ante', [10, 10, 10], ['"tim @ t1" posts an ante of 0.50']],
  ])('counts the whole file in cents if only %s has decimals', (_, [tim, bob, cam], more) => {
    const { rawHands } = parseEntries(['1', '2'].flatMap(n => wrap(
      ['"bob @ b2" posts a small blind of 1', '"cam @ c3" posts a big blind of 2', ...(n === '2' ? more : [])],
      TIM_BTN.replace('#7', '#' + n), `Player stacks: #1 "tim @ t1" (${n === '2' ? tim : 10}) | #2 "bob @ b2" (${bob}) | #3 "cam @ c3" (${cam})`)));
    expect(rawHands.map(h => [h.smallBlind, h.bigBlind, h.players[1].stack])).toEqual([[100, 200, 1000], [100, 200, 1000]]);
  });

  it('refuses a file with an amount that it cannot read', () => {
    const file = stack => () => parseEntries(wrap([], TIM_BTN, STACKS.replace('5000', stack)));
    expect(file('10.505')).toThrow('Invalid PokerNow amount.');
    expect(file('9'.repeat(17))).toThrow('PokerNow amount is too large.');
  });

  it('never takes a bomb pot for an ordinary hand', () => {
    // bob is all-in later for less, so the pot would balance without the forced bet of 10
    const { rawHands } = parseEntries(wrap([
      '"bob @ b2" posts a bet of 10.00 (bomb pot bet)', '"cam @ c3" calls 10.00 (bomb pot bet)', '"tim @ t1" calls 10.00 (bomb pot bet)',
      'Flop:  [2♣, 7♦, 9♥]', '"bob @ b2" checks', '"cam @ c3" bets 50.00', '"tim @ t1" calls 50.00', '"bob @ b2" calls 20.00 and go all in',
      '"cam @ c3" collected 150.00 from pot',
    ], TIM_BTN, 'Player stacks: #1 "tim @ t1" (200.00) | #2 "bob @ b2" (30.00) | #3 "cam @ c3" (200.00)'));
    for (const id of ['t1', 'b2', 'c3']) expect(convertHandsFor(rawHands, id).filter(h => h.valid)).toEqual([]);
  });

  it('uses the announced blind only for a player who is all-in for less', () => {
    const cam = (stack, post) => wrap([blinds[0].replace('100', '50'), `"cam @ c3" posts a big blind of ${post}`], TIM_BTN, four.replace('4000', stack));
    const { rawHands } = parseEntries(["The game's big blind was changed from 50 to 100.",
      ...cam(60, '60 and go all in'), ...cam(1000, 60), ...cam(150, '150 and go all in')]);
    expect(rawHands.map(h => h.bigBlind)).toEqual([100, 60, 150]);
  });

  it('takes the stakes of a hand without a small blind from the new level', () => {
    const { rawHands } = parseEntries([
      ...wrap(['"bob @ b2" posts a small blind of 40', '"cam @ c3" posts a big blind of 80'], TIM_BTN, four),
      "The game's small blind was changed from 40 to 50.", "The game's big blind was changed from 80 to 100.",
      ...wrap(['"bob @ b2" posts a big blind of 100'], TIM_BTN, four),
    ]);
    expect(rawHands.map(h => [h.smallBlind, h.bigBlind])).toEqual([[40, 80], [50, 100]]);
  });

  it('prices a call at the new stakes even when the BB is all-in for less', () => {
    const stacks = 'Player stacks: #1 "tim @ t1" (100.00) | #2 "bob @ b2" (80.00) | #3 "cam @ c3" (1.50)';
    const { rawHands } = parseEntries([
      "The game's big blind was changed from 2.00 to 5.00.",
      "The game's small blind was changed from 1.00 to 2.00.",
      ...wrap([
        '"bob @ b2" posts a small blind of 2.00', '"cam @ c3" posts a big blind of 1.50 and go all in',
        '"tim @ t1" calls 5.00', '"bob @ b2" calls 5.00', '"bob @ b2" collected 11.50 from pot',
      ], TIM_BTN, stacks),
    ]);
    const [hand] = convertHandsFor(rawHands, 't1');
    expect(hand.valid).toBe(true);
    expect(hand.replay.setup.bb).toBe(500);
    expect(ReplayEngine.initState(hand.replay.setup).committed).toEqual([0, 200, 150]);
    expect(analyzeHand(hand.replay)).toMatchObject({ vpip: true, pfr: false, net: -500 });
  });

  it('takes the price from the last hand with blinds when no change was announced', () => {
    const stacks = (cam, more = '') => `Player stacks: #1 "tim @ t1" (100.00) | #2 "bob @ b2" (80.00) | #3 "cam @ c3" (${cam})${more}`;
    const { rawHands } = parseEntries([
      ...wrap([
        '"bob @ b2" posts a small blind of 1.00', '"cam @ c3" posts a big blind of 2.00', '"tim @ t1" folds', '"bob @ b2" folds',
        'Uncalled bet of 1.00 returned to "cam @ c3"', '"cam @ c3" collected 2.00 from pot',
      ], TIM_BTN, stacks('50.00')),
      ...wrap([], TIM_BTN, stacks('50.00')),
      ...wrap([
        '"bob @ b2" posts a small blind of 1.00', '"cam @ c3" posts a big blind of 0.50 and go all in',
        '"tim @ t1" calls 2.00', '"bob @ b2" calls 2.00', '"bob @ b2" collected 4.50 from pot',
      ], TIM_BTN, stacks('0.50')),
      ...wrap([
        '"bob @ b2" posts a small blind of 0.60 and go all in', '"cam @ c3" posts a big blind of 0.50 and go all in',
        '"dee @ d4" posts a missed big blind of 2.00', '"dee @ d4" checks', '"tim @ t1" folds',
        'Uncalled bet of 1.40 returned to "dee @ d4"', '"dee @ d4" collected 1.70 from pot',
      ], TIM_BTN, stacks('0.50', ' | #4 "dee @ d4" (60.00)').replace('80.00', '0.60')),
    ]);
    const [, , limped, returning] = convertHandsFor(rawHands, 't1');
    expect([limped.valid, limped.summary.stakes]).toEqual([true, '$1/$2']);
    expect(limped.replay.actions.map(a => a.type)).toEqual(['call', 'call']);
    expect(analyzeHand(limped.replay)).toMatchObject({ bb: 200, vpip: true, pfr: false, net: -200 });
    expect([returning.valid, returning.summary.stakes]).toEqual([true, '$1/$2']);
    expect(nets(returning.replay)).toEqual([0, -60, -50, 110]);
  });

  it('skips ambiguous posts instead of silently attributing their chips to the normal blinds', async () => {
    const log = parse([
      ...blinds, '"dee @ d4" posts a mystery blind of 100',
      '"dee @ d4" folds', '"tim @ t1" folds', '"bob @ b2" folds', '"cam @ c3" collected 200 from pot',
    ]);
    const { rows, skipped } = await runScreen({ ...log, heroId: 'b2' });
    expect(rows).toEqual([]);
    expect(skipped).toBe(1);
  });
});

describe('PokerNow CSV bomb pots', () => {
  const stacks = 'Player stacks: #1 "tim @ t1" (50.00) | #2 "bob @ b2" (50.00) | #3 "cam @ c3" (50.00)';
  const ordinary = wrap([
    '"bob @ b2" posts a small blind of 1.00', '"cam @ c3" posts a big blind of 2.00',
    '"tim @ t1" raises to 5.00', '"bob @ b2" folds', '"cam @ c3" folds',
    'Uncalled bet of 3.00 returned to "tim @ t1"', '"tim @ t1" collected 5.00 from pot',
  ], TIM_BTN, stacks);
  const bombPot = wrap([
    '"tim @ t1" posts a bet of 4.00 (bomb pot bet)', '"bob @ b2" calls 4.00 (bomb pot bet)', '"cam @ c3" calls 4.00 (bomb pot bet)',
    'Flop:  [2♣, 7♦, 9♥]', 'Flop (second board):  [K♠, Q♠, J♠]',
    '"bob @ b2" bets 10.00', '"cam @ c3" folds', '"tim @ t1" calls 10.00',
    'Turn: 2♣, 7♦, 9♥ [3♠]', 'Turn (second board): K♠, Q♠, J♠ [4♥]', '"bob @ b2" checks', '"tim @ t1" checks',
    'River: 2♣, 7♦, 9♥, 3♠ [5♦]', 'River (second board): K♠, Q♠, J♠, 4♥ [6♣]', '"bob @ b2" checks', '"tim @ t1" checks',
    '"bob @ b2" collected 16.00 from pot with Pair, 9\'s (combination: 9♥, 9♣, 7♦, 5♦, 3♠)',
    '"bob @ b2" collected 16.00 from pot with Pair, K\'s on the second board  (combination: K♠, K♥, Q♠, J♠, 6♣)',
  ], TIM_BTN.replace('#7 (id: h7)', '#8 (id: h8)'), stacks);

  it('counts the chips of a bomb pot without counting its forced bets as play', async () => {
    const log = parseEntries([...ordinary, ...bombPot]);
    const nets = {};
    for (const id of ['t1', 'b2', 'c3']) {
      const { report, extras, skipped, total } = await runScreen({ ...log, heroId: id });
      expect([report.hands.length, extras.length, skipped, total]).toEqual([1, 1, 0, 2]);
      expect(extras[0]).toMatchObject({ handId: 'h8', name: 'Bomb pot #8', insight: null,
        stats: { players: 3, pos: null, vpip: false, pfr: false, tbOpp: false, calls: 0, pot: 3200 } });
      nets[id] = [report.hands[0].net, extras[0].stats.net];
    }
    expect(nets).toEqual({ t1: [300, -1400], b2: [-100, 1800], c3: [-200, -400] });
  });

  it('adds a 7-2 bounty that follows a bomb pot to its result', async () => {
    const log = parseEntries([...ordinary, ...bombPot, '"tim @ t1" paid 1.00 for the 7-2 bounty to "bob @ b2"',
      '"cam @ c3" paid 1.00 for the 7-2 bounty to "bob @ b2"', '"bob @ b2" collected 2.00 from the 7-2 bounty']);
    for (const [heroId, net] of [['t1', -1500], ['b2', 2000], ['c3', -500]]) {
      expect((await runScreen({ ...log, heroId })).extras).toMatchObject([{ stats: { net, pot: 3200 } }]);
    }
  });

  it('counts only the chips of a hand on two boards, and keeps an ordinary hand that was run twice', async () => {
    const lines = second => wrap([
      '"bob @ b2" posts a small blind of 1.00', '"cam @ c3" posts a big blind of 2.00', '"tim @ t1" raises to 6.00',
      '"bob @ b2" folds', '"cam @ c3" calls 6.00', 'Flop:  [2♣, 7♦, 9♥]', ...second,
      '"cam @ c3" bets 44.00 and go all in', '"tim @ t1" calls 44.00 and go all in',
      ...(second.length ? [] : ['Flop (second run):  [2♣, 7♦, 9♥]']),
      'Turn: 2♣, 7♦, 9♥ [3♠]', `Turn (second ${second.length ? 'board' : 'run'}): 2♣, 7♦, 9♥ [4♥]`,
      'River: 2♣, 7♦, 9♥, 3♠ [5♦]', `River (second ${second.length ? 'board' : 'run'}): 2♣, 7♦, 9♥, 4♥ [6♣]`,
      '"tim @ t1" collected 50.50 from pot', '"cam @ c3" collected 50.50 from pot on the second board',
    ], TIM_BTN, stacks);
    const double = await runScreen({ ...parseEntries(lines(['Flop (second board):  [K♠, Q♠, J♠]'])), heroId: 't1' });
    expect([double.rows.length, double.extras.length, double.skipped]).toEqual([0, 1, 0]);
    expect(double.extras).toMatchObject([{ name: 'Double board hand #7', stats: { net: 50, vpip: false } }]);
    const twice = await runScreen({ ...parseEntries(lines([])), heroId: 't1' });
    expect([twice.rows.length, twice.extras.length, twice.rows[0].summary.runTwice]).toEqual([1, 0, true]);
  });

  it('counts the chips of an Omaha hand too, and keeps it out of the player list', async () => {
    const omaha = wrap([
      '"bob @ b2" posts a small blind of 1.00', '"cam @ c3" posts a big blind of 2.00', '"tim @ t1" calls 2.00', '"bob @ b2" folds',
      '"cam @ c3" checks', 'Flop:  [2♣, 7♦, 9♥]', '"cam @ c3" bets 5.00', '"tim @ t1" calls 5.00',
      'Turn: 2♣, 7♦, 9♥ [3♠]', '"cam @ c3" bets 10.00', '"tim @ t1" folds',
      'Uncalled bet of 10.00 returned to "cam @ c3"', '"cam @ c3" collected 15.00 from pot',
    ], '-- starting hand #9 (id: h9)  Pot Limit Omaha Hi (dealer: "tim @ t1") --', stacks);
    const log = parseEntries([...ordinary, ...omaha]);
    expect(log.players.map(p => p.count)).toEqual([1, 1, 1]);
    const { report, extras, skipped, other, total } = await runScreen({ ...log, heroId: 't1' });
    expect([report.hands.length, skipped, other, total]).toEqual([1, 0, 0, 2]);
    expect(extras).toMatchObject([{ handId: 'h9', name: 'Omaha hand #9', insight: null, stats: { net: -700, pot: 1500, vpip: false } }]);
  });

  it('leaves a bomb pot out if its chips do not add up, and counts a repeated one once', async () => {
    const short = bombPot.filter(line => !line.includes('second board  '));
    expect(await runScreen({ ...parseEntries([...ordinary, ...short]), heroId: 't1' })).toMatchObject({ extras: [], other: 1, skipped: 0 });
    const twice = await runScreen({ ...parseEntries([...ordinary, ...bombPot, ...bombPot]), heroId: 't1', identity: {} });
    expect(twice.extras).toHaveLength(1);
    expect(twice.duplicates).toBe(1);
  });
});

describe('logs from before November 2022', () => {
  const header = "-- starting hand #1  (No Limit Texas Hold'em) (dealer: \"tim @ t1\") --";
  const steal = [
    '"tim @ t1" posts a small blind of 10', '"bob @ b2" posts a big blind of 20', '"tim @ t1" raises to 60',
    '"bob @ b2" folds', 'Uncalled bet of 40 returned to "tim @ t1"', '"tim @ t1" collected 40 from pot',
  ];

  it('reads a hand whose header has no ID', () => {
    const { players, rawHands } = parseEntries(wrap(steal, header));
    expect(players.map(p => [p.id, p.count])).toEqual([['b2', 1], ['t1', 1]]);
    expect(rawHands[0]).toMatchObject({ number: '1', gameType: 'th', dealerSeat: 1 });
    const [hand] = convertHandsFor(rawHands, 't1');
    expect(hand.valid).toBe(true);
    expect(analyzeHand(hand.replay).net).toBe(20);
  });

  it.each([
    ["(No Limit Texas Hold'em) (dead button)", 'th'],
    ['(Pot Limit Omaha Hi/Lo 8 or Better) (dealer: "tim @ t1")', 'plo'],
  ])('reads the game from %s', (label, type) => {
    expect(handOf([], '-- starting hand #1  ' + label + ' --')).toMatchObject({ number: '1', gameType: type });
  });

  it('gives a deal the same ID in every export of the game', async () => {
    const ids = async log => (await runScreen({ ...log, heroId: 't1' })).rows.map(r => r.handId);
    const one = wrap(steal, header), two = wrap(steal, header.replace('#1', '#2'));
    expect(await ids(parseEntries(one))).toEqual(['1@' + AT]);
    expect(await ids(parseEntries([...one, ...two]))).toEqual(['1@' + AT, '2@' + AT]);
  });

  it('reads blind levels announced in cents next to decimal amounts', () => {
    const { rawHands } = parseEntries([
      "The game's small blind was changed from 10 to 5.",
      "The game's big blind was changed from 20 to 10.",
      ...wrap([
        '"bob @ b2" posts a small blind of 0.05', '"cam @ c3" posts a big blind of 0.06 and go all in',
        '"tim @ t1" calls 0.10', '"bob @ b2" calls 0.10', '"bob @ b2" collected 0.26 from pot',
      ], header, 'Player stacks: #1 "tim @ t1" (10.00) | #2 "bob @ b2" (8.00) | #3 "cam @ c3" (0.06)'),
      ...wrap(['"bob @ b2" posts a big blind of 0.10'], header, STACKS.replace('5000', '9.90').replace('3000', '8.16')),
    ]);
    const [hand] = convertHandsFor(rawHands, 't1');
    expect(hand.valid).toBe(true);
    expect(hand.replay.setup).toMatchObject({ sb: 5, bb: 10 });
    expect([rawHands[1].smallBlind, rawHands[1].bigBlind]).toEqual([5, 10]);
  });
});

// three heads-up hands, tim_test01 vs bob_test01; the download is newest first
const LOG3 = `entry,at,order
"The player ""tim_test01 @ id_test001"" quits the game with a stack of 0.",2026-09-15T18:45:59.442Z,178949795944200
"-- ending hand #3 --",2026-09-15T18:45:53.358Z,178949795335801
"""bob_test01 @ id_test002"" collected 3280 from pot with Pair, Q's (combination: 10♥, J♦, A♣, Q♣, Q♥)",2026-09-15T18:45:53.358Z,178949795335800
"River: 6♦, J♦, 3♠, 10♥ [A♣]",2026-09-15T18:45:49.294Z,178949794929400
"Turn: 6♦, J♦, 3♠ [10♥]",2026-09-15T18:45:45.292Z,178949794529200
"Flop:  [6♦, J♦, 3♠]",2026-09-15T18:45:41.273Z,178949794127300
"""bob_test01 @ id_test002"" shows a Q♣, Q♥.",2026-09-15T18:45:37.253Z,178949793725301
"""tim_test01 @ id_test001"" shows a 9♣, 4♥.",2026-09-15T18:45:37.253Z,178949793725300
"""bob_test01 @ id_test002"" calls 1640",2026-09-15T18:45:36.408Z,178949793640800
"""tim_test01 @ id_test001"" raises to 1640 and go all in",2026-09-15T18:45:34.166Z,178949793416600
"""bob_test01 @ id_test002"" raises to 60",2026-09-15T18:45:30.841Z,178949793084100
"""tim_test01 @ id_test001"" posts a big blind of 20",2026-09-15T18:45:23.550Z,178949792355005
"""bob_test01 @ id_test002"" posts a small blind of 10",2026-09-15T18:45:23.550Z,178949792355004
"Your hand is 9♣, 4♥",2026-09-15T18:45:23.550Z,178949792355002
"Player stacks: #1 ""tim_test01 @ id_test001"" (1640) | #2 ""bob_test01 @ id_test002"" (6360)",2026-09-15T18:45:23.550Z,178949792355001
"-- starting hand #3 (id: handtest0002)  No Limit Texas Hold'em (dealer: ""bob_test01 @ id_test002"") --",2026-09-15T18:45:23.550Z,178949792355000
"-- ending hand #2 --",2026-09-15T18:45:17.538Z,178949791753801
"""bob_test01 @ id_test002"" collected 6360 from pot with Straight, A High (combination: 10♠, J♦, Q♦, K♣, A♦)",2026-09-15T18:45:17.538Z,178949791753800
"River: A♠, A♦, 2♦, 10♠ [J♦]",2026-09-15T18:45:13.529Z,178949791352900
"Turn: A♠, A♦, 2♦ [10♠]",2026-09-15T18:45:09.521Z,178949790952100
"Flop:  [A♠, A♦, 2♦]",2026-09-15T18:45:05.516Z,178949790551600
"""bob_test01 @ id_test002"" shows a K♣, Q♦.",2026-09-15T18:45:01.502Z,178949790150201
"""tim_test01 @ id_test001"" shows a 3♠, J♠.",2026-09-15T18:45:01.502Z,178949790150200
"""tim_test01 @ id_test001"" calls 3180",2026-09-15T18:45:00.575Z,178949790057500
"""bob_test01 @ id_test002"" raises to 3180 and go all in",2026-09-15T18:44:58.442Z,178949789844200
"""tim_test01 @ id_test001"" raises to 60",2026-09-15T18:44:55.668Z,178949789566800
"""bob_test01 @ id_test002"" posts a big blind of 20",2026-09-15T18:44:52.324Z,178949789232405
"""tim_test01 @ id_test001"" posts a small blind of 10",2026-09-15T18:44:52.324Z,178949789232404
"Your hand is 3♠, J♠",2026-09-15T18:44:52.324Z,178949789232402
"Player stacks: #1 ""tim_test01 @ id_test001"" (4820) | #2 ""bob_test01 @ id_test002"" (3180)",2026-09-15T18:44:52.324Z,178949789232401
"-- starting hand #2 (id: handtest0003)  No Limit Texas Hold'em (dealer: ""tim_test01 @ id_test001"") --",2026-09-15T18:44:52.324Z,178949789232400
"-- ending hand #1 --",2026-09-15T18:44:49.399Z,178949788939902
"""bob_test01 @ id_test002"" collected 360 from pot",2026-09-15T18:44:49.399Z,178949788939901
"Uncalled bet of 360 returned to ""bob_test01 @ id_test002""",2026-09-15T18:44:49.399Z,178949788939900
"""tim_test01 @ id_test001"" folds",2026-09-15T18:44:48.559Z,178949788855900
"""bob_test01 @ id_test002"" raises to 480",2026-09-15T18:44:45.462Z,178949788546200
"""tim_test01 @ id_test001"" bets 120",2026-09-15T18:44:40.017Z,178949788001700
"River: 10♦, J♦, J♣, 3♠ [2♦]",2026-09-15T18:44:32.247Z,178949787224700
"""bob_test01 @ id_test002"" checks",2026-09-15T18:44:31.407Z,178949787140700
"""tim_test01 @ id_test001"" checks",2026-09-15T18:44:29.834Z,178949786983400
"Turn: 10♦, J♦, J♣ [3♠]",2026-09-15T18:44:24.972Z,178949786497200
"""bob_test01 @ id_test002"" checks",2026-09-15T18:44:24.136Z,178949786413600
"""tim_test01 @ id_test001"" checks",2026-09-15T18:44:21.726Z,178949786172600
"Flop:  [10♦, J♦, J♣]",2026-09-15T18:44:17.236Z,178949785723600
"""tim_test01 @ id_test001"" calls 60",2026-09-15T18:44:16.426Z,178949785642600
"""bob_test01 @ id_test002"" raises to 60",2026-09-15T18:44:14.305Z,178949785430500
"""tim_test01 @ id_test001"" posts a big blind of 20",2026-09-15T18:44:06.093Z,178949784609307
"""bob_test01 @ id_test002"" posts a small blind of 10",2026-09-15T18:44:06.093Z,178949784609306
"Your hand is 7♥, 6♣",2026-09-15T18:44:06.093Z,178949784609304
"Player stacks: #1 ""tim_test01 @ id_test001"" (5000) | #2 ""bob_test01 @ id_test002"" (3000)",2026-09-15T18:44:06.093Z,178949784609303
"The player ""bob_test01 @ id_test002"" joined the game with a stack of 3000.",2026-09-15T18:44:06.093Z,178949784609302
"The player ""tim_test01 @ id_test001"" joined the game with a stack of 5000.",2026-09-15T18:44:06.093Z,178949784609301
"-- starting hand #1 (id: handtest0001)  No Limit Texas Hold'em (dealer: ""bob_test01 @ id_test002"") --",2026-09-15T18:44:06.093Z,178949784609300
"The admin approved the player ""bob_test01 @ id_test002"" participation with a stack of 3000.",2026-09-15T18:44:04.613Z,178949784461300
"The player ""bob_test01 @ id_test002"" requested a seat.",2026-09-15T18:44:01.118Z,178949784111800
"The admin approved the player ""tim_test01 @ id_test001"" participation with a stack of 5000.",2026-09-15T18:43:51.711Z,178949783171101
"The player ""tim_test01 @ id_test001"" requested a seat.",2026-09-15T18:43:51.711Z,178949783171100
`;

// one hand, no showdown, seats 9 and 10
const LOG1 = `entry,at,order
"The admin ""tim_test01 @ id_test001"" enqueued the game stop on next hand.",2026-05-25T05:44:14.162Z,177968785416200
"-- ending hand #1 --",2026-05-25T05:44:12.965Z,177968785296502
"""bob_test01 @ id_test003"" collected 300 from pot",2026-05-25T05:44:12.965Z,177968785296501
"Uncalled bet of 300 returned to ""bob_test01 @ id_test003""",2026-05-25T05:44:12.965Z,177968785296500
"""tim_test01 @ id_test001"" folds",2026-05-25T05:44:12.135Z,177968785213500
"""bob_test01 @ id_test003"" bets 300",2026-05-25T05:44:08.428Z,177968784842800
"River: 9♥, 2♥, 5♠, 2♠ [K♦]",2026-05-25T05:44:04.157Z,177968784415700
"""tim_test01 @ id_test001"" calls 90",2026-05-25T05:44:03.305Z,177968784330500
"""bob_test01 @ id_test003"" bets 90",2026-05-25T05:44:00.164Z,177968784016400
"Turn: 9♥, 2♥, 5♠ [2♠]",2026-05-25T05:43:53.366Z,177968783336600
"""tim_test01 @ id_test001"" checks",2026-05-25T05:43:52.480Z,177968783248000
"""bob_test01 @ id_test003"" checks",2026-05-25T05:43:50.509Z,177968783050900
"Flop:  [9♥, 2♥, 5♠]",2026-05-25T05:43:36.740Z,177968781674000
"""bob_test01 @ id_test003"" calls 60",2026-05-25T05:43:35.927Z,177968781592700
"""tim_test01 @ id_test001"" raises to 60",2026-05-25T05:43:32.350Z,177968781235000
"""bob_test01 @ id_test003"" posts a big blind of 20",2026-05-25T05:43:25.537Z,177968780553707
"""tim_test01 @ id_test001"" posts a small blind of 10",2026-05-25T05:43:25.537Z,177968780553706
"Your hand is 8♥, 8♠",2026-05-25T05:43:25.537Z,177968780553704
"Player stacks: #9 ""tim_test01 @ id_test001"" (500) | #10 ""bob_test01 @ id_test003"" (500)",2026-05-25T05:43:25.537Z,177968780553703
"The player ""bob_test01 @ id_test003"" joined the game with a stack of 500.",2026-05-25T05:43:25.537Z,177968780553702
"The player ""tim_test01 @ id_test001"" joined the game with a stack of 500.",2026-05-25T05:43:25.537Z,177968780553701
"-- starting hand #1 (id: handtest0004)  No Limit Texas Hold'em (dealer: ""tim_test01 @ id_test001"") --",2026-05-25T05:43:25.537Z,177968780553700
"The admin approved the player ""tim_test01 @ id_test001"" participation with a stack of 500.",2026-05-25T05:43:23.183Z,177968780318301
"The player ""tim_test01 @ id_test001"" requested a seat.",2026-05-25T05:43:23.183Z,177968780318300
"The admin approved the player ""bob_test01 @ id_test003"" participation with a stack of 500.",2026-05-25T05:43:19.609Z,177968779960900
"The player ""bob_test01 @ id_test003"" requested a seat.",2026-05-25T05:43:16.372Z,177968779637200
`;

describe('three-hand heads-up log', () => {
  const parsed = () => parsePokerNowCsv(LOG3);

  it('infers the hero from a showdown reveal and replays the order column', () => {
    const out = parsed();
    expect(out.exportHeroId).toBe('id_test001');
    expect(out.rawHands.map((h) => h.number)).toEqual(['1', '2', '3']);
    expect(out.players).toEqual([
      { id: 'id_test002', name: 'bob_test01', count: 3 },
      { id: 'id_test001', name: 'tim_test01', count: 3 },
    ]);
  });

  it('moves "Your hand is" onto the hero player entry', () => {
    const hands = parsed().rawHands;
    expect(hands.map((h) => h.players.find((p) => p.id === 'id_test001').hand))
      .toEqual([['7h', '6c'], ['3s', 'Js'], ['9c', '4h']]);
    expect(hands.every((h) => !('yourHand' in h))).toBe(true);
    expect(hands.every((h) => !h.players.find((p) => p.id === 'id_test002').hand)).toBe(true);
  });

  it('rebuilds hand 1 seats, blinds and the whole event stream', () => {
    const h = parsed().rawHands[0];
    expect(h.id).toBe('handtest0001');
    expect(h.gameType).toBe('th');
    expect(h.dealerSeat).toBe(2);
    expect([h.smallBlind, h.bigBlind, h.ante]).toEqual([10, 20, 0]);
    expect(h.players.map((p) => [p.seat, p.name, p.id, p.stack])).toEqual([
      [1, 'tim_test01', 'id_test001', 5000],
      [2, 'bob_test01', 'id_test002', 3000],
    ]);
    expect(h.events.map((e) => e.payload)).toEqual([
      { type: 3, seat: 2, value: 10 },
      { type: 2, seat: 1, value: 20 },
      { type: 8, seat: 2, value: 60 },
      { type: 7, seat: 1, value: 60 },
      { type: 9, cards: ['Td', 'Jd', 'Jc'], turn: 1, run: 1 },
      { type: 0, seat: 1 },
      { type: 0, seat: 2 },
      { type: 9, cards: ['3s'], turn: 2, run: 1 },
      { type: 0, seat: 1 },
      { type: 0, seat: 2 },
      { type: 9, cards: ['2d'], turn: 3, run: 1 },
      { type: 8, seat: 1, value: 120 },
      { type: 8, seat: 2, value: 480 },
      { type: 11, seat: 1 },
      { type: 16, seat: 2, value: 360 },
      { type: 10, seat: 2, value: 360 },
      END,
    ]);
  });

  it('turns showdown reveals into SHOW events and collections into WIN', () => {
    const [, h2, h3] = parsed().rawHands;
    expect(h2.dealerSeat).toBe(1);
    expect(h2.events.filter((e) => e.payload.type === 12).map((e) => e.payload)).toEqual([
      { type: 12, seat: 1, cards: ['3s', 'Js'] },
      { type: 12, seat: 2, cards: ['Kc', 'Qd'] },
    ]);
    expect(h2.events.filter((e) => e.payload.type === 10).map((e) => e.payload)).toEqual([{ type: 10, seat: 2, value: 6360 }]);
    expect(h3.events.filter((e) => e.payload.type === 10).map((e) => e.payload)).toEqual([{ type: 10, seat: 2, value: 3280 }]);
  });

  it('converts all three hands around the hero', () => {
    const out = convertHandsFor(parsed().rawHands, 'id_test001');
    expect(out.map((h) => h.number)).toEqual([1, 2, 3]);
    expect(out.every((h) => h.valid)).toBe(true);
    expect(out.map((h) => h.replay.hero)).toEqual([1, 0, 1]);
    expect(out.map((h) => h.replay.board.map((c) => c.v + c.s).join(' '))).toEqual([
      'Td Jd Jc 3s 2d',
      'As Ad 2d Ts Jd',
      '6d Jd 3s Th Ac',
    ]);
    expect(out.map((h) => h.replay.won)).toEqual([{ 0: 360 }, { 1: 6360 }, { 0: 3280 }]);
    expect(out.map((h) => h.summary.stakes)).toEqual(['10/20', '10/20', '10/20']);
  });

  it('gives the hero the cards the log only ever showed as "Your hand is"', () => {
    const h1 = convertHandsFor(parsePokerNowCsv(LOG3).rawHands, 'id_test001')[0];
    expect(h1.summary.heroCards).toEqual([card('7h'), card('6c')]);
    expect(h1.replay.setup.seats[0].cards).toBe(null); // bob_test01 never showed
  });
});

describe('one-hand log with no showdown', () => {
  const parsed = () => parsePokerNowCsv(LOG1);

  it('leaves the hero unknown and the hole cards on the hand', () => {
    const out = parsed();
    expect(out.exportHeroId).toBe(null);
    const h = out.rawHands[0];
    expect(h.yourHand).toEqual(['8h', '8s']);
    expect(h.players.map((p) => [p.seat, p.name, p.id])).toEqual([
      [9, 'tim_test01', 'id_test001'],
      [10, 'bob_test01', 'id_test003'],
    ]);
    expect(h.dealerSeat).toBe(9);
    expect(h.players.some((p) => p.hand)).toBe(false);
  });

  it('hands the cards to whichever player you say you are', () => {
    const cards = [card('8h'), card('8s')];
    const asTim = convertHandsFor(parsed().rawHands, 'id_test001')[0];
    expect(asTim.valid).toBe(true);
    expect(asTim.replay.hero).toBe(0);
    expect(asTim.replay.setup.seats.map((s) => s.cards)).toEqual([cards, null]);
    expect(asTim.replay.won).toEqual({ 1: 300 });

    const asBob = convertHandsFor(parsed().rawHands, 'id_test003')[0];
    expect(asBob.replay.hero).toBe(1);
    expect(asBob.replay.setup.seats.map((s) => s.cards)).toEqual([null, cards]);
  });

  it.each([
    ['both cards', 'K♠, K♥', [card('Ks'), card('Kh')]],
    ['one card', 'K♠', null],
  ])('keeps the cards from a player who showed %s of another hand', (_, shown, first) => {
    const { exportHeroId, rawHands } = parseEntries([
      ...wrap(['Your hand is J♠, 5♥', `"bob @ b2" shows a ${shown}.`]),
      ...wrap(['Your hand is A♠, A♦'], TIM_BTN.replace('#7 (id: h7)', '#8 (id: h8)')),
    ]);
    expect(exportHeroId).toBe(null);
    const cards = id => convertHandsFor(rawHands, id).map(h => h.summary.heroCards);
    expect(cards('b2')).toEqual([first, null]);
    expect(cards('t1')).toEqual([[card('Js'), card('5h')], [card('As'), card('Ad')]]);
  });

  it('leaves both seats cardless when nobody is picked', () => {
    const h = convertAllHands(parsed().rawHands, null)[0];
    expect(h.replay.hero).toBe(null);
    expect(h.replay.setup.seats.map((s) => s.cards)).toEqual([null, null]);
  });
});

describe('session labels', () => {
  it('strips .csv the same way as .json', () => {
    expect(sessionLabel('poker_now_log_abc.csv')).toBe('poker_now_log_abc');
    expect(sessionLabel('poker_now_log_abc.csv')).toBe(sessionLabel('poker_now_log_abc.json'));
  });

  it('drops a generated .csv export name', () => {
    expect(cleanSessionLabel('poker_now_log_pglXYZ.csv')).toBe(null);
    expect(cleanSessionLabel('friday game.csv')).toBe('friday game');
  });

  it('keeps the dashes in a PokerStars or GGPoker file name', () => {
    const stars = "HH20261210 Halley - $0.05-$0.10 - USD No Limit Hold'em";
    expect(cleanSessionLabel(stars + '.txt')).toBe(stars);
    expect(cleanSessionLabel('GG20261213-1300 - NLHWhite13 - 0.25 - 0.5 - 6max.txt')).toBe('GG20261213-1300 - NLHWhite13 - 0.25 - 0.5 - 6max');
    expect(cleanSessionLabel('friday-game_2.csv')).toBe('friday game 2');
    expect(cleanSessionLabel('poker-now-hands-game-pglAb_9-x.json')).toBe(null);
  });

  it('tells a typed session name from a generated file name', () => {
    for (const name of ['Thanksgiving', 'WednesdayNight', 'ThursdayNightHomeGame', 'Holiday game 1-2']) {
      expect(cleanSessionLabel(name)).toBe(name);
      expect(sessionName({ label: name, legacy: true, complete: true, at: AT })).toBe(name);
    }
    for (const file of ['poker_now_log_pglAb3dEf7hIjKlMnOpQrStU', 'poker-now-hands-game-pglAb3d_f7hIjKl-nOpQrStU (1)',
      'poker_now_log_Ab3dEf7hIjKlMnOpQrStUvWx', 'PokerNow']) expect(cleanSessionLabel(file)).toBe(null);
    expect(cleanSessionLabel('friday_night.csv')).toBe('friday night');
  });
});
