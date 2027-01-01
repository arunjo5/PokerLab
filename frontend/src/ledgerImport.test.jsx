import { chooseOption } from './testDropdown.js';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { validRecord } from '../../backend/src/lib/bankroll.ts';
import { UploadModal } from './UploadModal.jsx';
import { isLedger, parseLedger, ledgerSummary, linkedLedger, matchLedger } from './ledgerImport.js';
import { parsePokerNowCsv } from './pokernowCsv.js';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

const header = 'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net';
const first = '"Lane, Alex",p1,2026-05-14T20:30:00.000Z,2026-05-14T21:00:00.000Z,5000,5700,0,700';
const second = 'Alex,p1,2026-05-14T21:30:00.000Z,2026-05-14T22:30:00.000Z,4000,3500,0,-500';
const other = 'Robin,p2,2026-05-14T20:30:00.000Z,,10000,,9800,-200';
const csv = '\uFEFF' + [header, first, second, other].join('\r\n');
const table = 'pgl' + 'A'.repeat(22), otherTable = 'pgl' + 'B'.repeat(22);
const log = {
  gameId: table, playerId: 'p1',
  hands: [{
    number: '1', startedAt: '2026-05-14T20:31:00Z', gameType: 'th', dealerSeat: 0,
    players: [{ id: 'p1', name: 'Alex', seat: 0, stack: 5000 }, { id: 'p2', name: 'Robin', seat: 1, stack: 5000 }],
    smallBlind: 50, bigBlind: 100,
    events: [
      { type: 3, seat: 0, value: 50 }, { type: 2, seat: 1, value: 100 },
      { type: 7, seat: 0, value: 100 }, { type: 0, seat: 1 },
      { type: 9, cards: ['Jh', 'Td', '2s'], turn: 1 },
      { type: 8, seat: 1, value: 150 }, { type: 11, seat: 0 },
      { type: 16, seat: 1, value: 150 }, { type: 10, seat: 1, value: 200 },
    ].map(payload => ({ payload })),
  }],
};
const logFile = () => new File([JSON.stringify(log)], 'poker-now-hands-game-' + table + '.json');
const ledgerFile = (id = table) => new File([csv], 'ledger_' + id + '.csv');
const get = async ledger => ledgerSummary(ledger, ledger.players.find(p => p.id === 'p1'), '$', 1);

describe('PokerNow ledgers', () => {
  it('combines repeated stints without including a break, duplicate rows or source IDs', async () => {
    const ledger = parseLedger(csv + '\r\n' + first);
    expect(isLedger(csv)).toBe(true);
    expect(isLedger('entry,at,order')).toBe(false);
    expect(ledger.players).toHaveLength(2);
    const report = await get(ledger);
    expect(report).toMatchObject({
      buyIn: 9000, buyOut: 9200, stack: 0, net: 200, hero: 'Lane, Alex', minutes: 90,
      opponents: [{ name: 'Robin', net: -200 }], key: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(JSON.stringify(report)).not.toContain('p1');
    expect(validRecord({ ...report, sessionId: null })).toBe(true);
    expect((await get(parseLedger([header, other, second, first].join('\n')))).key).toBe(report.key);
  });

  it('leaves out opponents who were never dealt a hand', async () => {
    const rows = ['Kim,p3,2026-05-14T20:30:00.000Z,2026-05-14T21:00:00.000Z,100,100,0,0',
      'Lee,p4,,2026-05-14T21:00:00.000Z,100,100,0,0', 'Max,p5,,,100,0,100,0'];
    const report = await get(parseLedger([csv, ...rows].join('\n')));
    expect(report.opponents.map(p => p.name)).toEqual(['Robin', 'Kim']);
    const undated = parseLedger('Name,Player ID,Buy-in,Buy-out,Net\nAlex,p1,10.00,9.00,-1.00\nKim,p3,5.00,5.00,0\nLee,p4,5.00,6.00,1.00');
    expect((await get(undated)).opponents.map(p => p.name)).toEqual(['Kim', 'Lee']);
  });

  it('preserves a seated player’s live stack, with no invented time or buy-out', async () => {
    const ledger = parseLedger(csv);
    const report = await ledgerSummary(ledger, ledger.players[1], 'chips', 1);
    expect(report).toMatchObject({ net: -200, stack: 9800, buyOut: 0, minutes: null, end: null });
    const final = parseLedger([header, other.replace(',,10000,,9800', ',2026-05-14T23:00:00Z,10000,9800,0')].join('\n'));
    expect((await ledgerSummary(final, final.players[0], 'chips', 1)).key).toBe(report.key);
  });

  it('parses precise decimal exports and blanks in older ledgers', () => {
    const sheet = parseLedger('Name,Player ID,Buy-in,Buy-out,Net\nAlex,p1,10.00,9.71,-0.29');
    expect(sheet.players[0]).toMatchObject({ net: -29, buyIn: 1000, start: null, end: null, minutes: null });
  });

  it('ignores seats that were never dealt a hand', async () => {
    const left = at => 'Alex,p1,,2026-05-14T' + at + ':00.000Z,5000,5000,0,0';
    const played = await get(parseLedger(csv));
    for (const unplayed of [[left('20:20')], [left('20:10'), left('20:20')], [left('22:40')], ['Alex,p1,,,5000,0,5000,0']]) {
      const { aliases, ...report } = await get(parseLedger([header, other, ...unplayed, second, first].join('\n')));
      expect(report).toEqual(played);
      expect(aliases).toHaveLength(1);
    }
    const lost = await get(parseLedger([header, left('20:20').replace('5000,0,0', '0,0,-5000'), first].join('\n')));
    expect(lost).toMatchObject({ net: -4300, start: '2026-05-14T20:30:00.000Z', minutes: null });
  });

  it('still knows the key of an entry that an unplayed seat had left without a start', async () => {
    const rows = [['p1', '2026-05-14T22:30:00.000Z', 14000, 14200, 0], ['p2', null, 10000, 0, 9800]];
    const hash = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['PokerNow', 'p1', rows])));
    const ledger = parseLedger([csv, 'Alex,p1,,2026-05-14T20:20:00.000Z,5000,5000,0,0'].join('\n'));
    expect((await get(ledger)).aliases).toEqual([Buffer.from(hash).toString('hex')]);
  });

  it('adds nit game escrow to the stack only when the net column counts it', () => {
    const row = net => header.replace(',net', ',nit_escrow,net') + '\nAlex,p1,2026-05-14T20:30:00.000Z,,5000,,4920,200,' + net;
    expect(parseLedger(row(120)).players[0]).toMatchObject({ stack: 5120, net: 120 });
    expect(parseLedger(row(-80)).players[0]).toMatchObject({ stack: 4920, net: -80 });
    expect(() => parseLedger(row(50))).toThrow(/balance/);
  });

  it.each([
    [first.replace('5700', '6700'), /balance/],
    [first.replace('5000', '12oops'), /amount/],
    [first.replace('20:30:', '23:30:'), /dates/],
    [first.replace('2026-05-14', '2026-02-30'), /dates/],
    [first + '\n' + first.replace('5700,0,700', '5900,0,900'), /conflicting/],
    [first + '\n' + second.replace('21:30:', '20:45:'), /overlap/],
  ])('rejects ambiguous or invalid rows %s', (line, error) => {
    expect(() => parseLedger(header + '\n' + line)).toThrow(error);
  });

  it('knows the keys a game was saved under before two IDs were linked', async () => {
    const phone = 'Alex,p3,2026-05-14T20:00:00.000Z,2026-05-14T20:20:00.000Z,2000,0,0,-2000';
    const ledger = parseLedger([header, phone, first, second, other].join('\n'));
    const alone = await Promise.all(ledger.players.map(p => ledgerSummary(ledger, p, '$', 1)));
    expect(alone.every(s => !s.aliases)).toBe(true);
    const linked = linkedLedger(ledger, new Map(['p1', 'p3'].map(id => [id, { group: 'me', name: 'Alex' }])));
    const both = await ledgerSummary(linked, linked.players[0], '$', 1);
    expect(both).toMatchObject({ net: -1800, minutes: 110, key: alone[0].key, aliases: [alone[1].key] });
  });

  it('joins a second ID with an overlapping and an unplayed seat', async () => {
    const phone = 'Alex,p3,2026-05-14T20:00:00.000Z,2026-05-14T20:45:00.000Z,2000,0,0,-2000';
    const waiting = 'Alex,p3,,2026-05-14T19:50:00.000Z,5000,5000,0,0';
    const ledger = parseLedger([header, waiting, phone, first, second, other].join('\n'));
    const [mobile, laptop] = await Promise.all(ledger.players.map(p => ledgerSummary(ledger, p, '$', 1)));
    const linked = linkedLedger(ledger, new Map(['p1', 'p3'].map(id => [id, { group: 'me', name: 'Alex' }])));
    const both = await ledgerSummary(linked, linked.players[0], '$', 1);
    expect(both).toMatchObject({ buyIn: 11000, net: -1800, minutes: 120, key: mobile.key });
    expect(both.aliases).toEqual([laptop.key, expect.stringMatching(/^[0-9a-f]{64}$/)]);
    const { aliases: _aliases, ...record } = both;
    expect(validRecord({ ...record, sessionId: null })).toBe(true);
  });

  it('matches a player who was dealt a single hand', () => {
    const deal = (time, ...ids) => ({ ...log.hands[0], startedAt: '2026-05-14T' + time + 'Z',
      players: ids.map((id, seat) => ({ id, name: id, seat, stack: 5000 })) });
    const rawHands = [deal('20:31:00.000', 'p1', 'p2'), deal('20:40:00.000', 'p1', 'p3')];
    const players = [{ id: 'p1', count: 2 }, { id: 'p2', count: 1 }, { id: 'p3', count: 1 }];
    const sam = 'Sam,p3,2026-05-14T20:40:00.050Z,2026-05-14T20:42:00.000Z,5000,5000,0,0';
    const pair = line => matchLedger({ rawHands, players }, parseLedger(csv + '\n' + line)).matches.map(p => p.id);
    expect(pair(sam)).toEqual(['p1', 'p2', 'p3']);
    expect(pair(sam.replaceAll('20:4', '21:4'))).toEqual(['p1', 'p2']);
  });

  it('matches a guest whose ledger row only has the ID after signing in', () => {
    const log = parsePokerNowCsv(['entry,at,order',
      `"-- starting hand #1 (id: h1)  No Limit Texas Hold'em (dealer: ""Alex @ guest"") --",2026-05-14T20:31:00.000Z,1`,
      '"Player stacks: #1 ""Alex @ guest"" (5000) | #2 ""Robin @ p2"" (5000)",2026-05-14T20:31:00.000Z,2',
      '-- ending hand #1 --,2026-05-14T20:32:00.000Z,3',
      '"The player ""Alex @ p1"" changed the ID from guest to p1 because authenticated login.",2026-05-14T20:33:00.000Z,4',
    ].join('\n'));
    expect(matchLedger(log, parseLedger(csv)).matches.map(m => [m.logId, m.count])).toEqual([['p1', 1], ['p2', 1]]);
  });

  it('rejects impossible pairings even with matching display names', () => {
    const inputs = { rawHands: log.hands, players: [{ name: 'Robin', id: 'someoneElse' }] };
    expect(matchLedger(inputs, parseLedger(csv)).error).toMatch(/No player IDs/);
    const stale = parseLedger(csv.replaceAll('2026-', '2025-'));
    expect(matchLedger({ ...inputs, players: [{ id: 'p1' }] }, stale).error).toMatch(/times/);
    const missing = { rawHands: [{ ...log.hands[0], startedAt: undefined }], players: [{ id: 'p1' }] };
    expect(matchLedger(missing, parseLedger(csv)).matches[0].verified).toBe(false);
  });

  it.each([['chips', '50', '100', '5000'], ['$', '0.50', '1.00', '50.00']])('takes %s from the amounts in a text log', (unit, sb, bb, stack) => {
    const lines = ['-- starting hand #1 (id: h1)  No Limit Texas Hold\'em (dealer: "Alex @ p1") --',
      `Player stacks: #1 "Alex @ p1" (${stack}) | #2 "Robin @ p2" (${stack})`,
      `"Alex @ p1" posts a small blind of ${sb}`, `"Robin @ p2" posts a big blind of ${bb}`, '"Alex @ p1" folds', '-- ending hand #1 --'];
    const text = 'entry,at,order\n' + lines.map((s, i) => '"' + s.replaceAll('"', '""') + '",2026-05-14T20:31:00Z,' + i).join('\n');
    expect(matchLedger(parsePokerNowCsv(text), parseLedger(csv))).toMatchObject({ unit, matches: [{ id: 'p1', buyIn: 9000 }, { id: 'p2' }] });
  });

  it('compares the table IDs in PokerNow’s own file names', async () => {
    const ledger = parseLedger(csv);
    const match = (logName, name) => matchLedger(
      { fileName: 'poker_now_log_' + logName + '.csv', rawHands: log.hands, players: [{ id: 'p2' }] }, { ...ledger, fileName: name });
    for (const name of ['ledger_' + table + '.csv', 'ledger_' + table + ' (1).csv', 'ledger_' + table + '-1.csv']) {
      expect(match(otherTable, name).error).toMatch(/table IDs/);
      for (const copy of ['', ' (1)', '-1']) expect(match(table + copy, name).matches[0].verified).toBe(true);
      expect(match('friday', name).matches[0].verified).toBe(false);
    }
    expect(match(table, 'ledger_tuesday.csv').matches[0].verified).toBe(false);
  });

  it('keeps the key of a saved ledger without dates', async () => {
    const ledger = parseLedger('Name,Player ID,Buy-in,Buy-out,Net\nAlex,p1,10.00,9.71,-0.29');
    expect((await get({ ...ledger, fileName: 'ledger_' + table + '.csv' })).key).toBe((await get(ledger)).key);
  });
});

const at = time => /^\d/.test(time) ? `2026-05-14T${time}:00.000Z` : time;
// A whole game in cents. Alex bought in twice and Robin still has chips.
const game = [
  ['Alex', 'p1', '20:00', '21:00', 5000, 0, 0],
  ['Alex', 'p1', '21:30', '22:30', 10000, 21500, 0],
  ['Robin', 'p2', '20:00', '', 10000, 0, 4600],
  ['Kim', 'p3', '20:15', '22:30', 7500, 6400, 0],
];
const sheet = (rows, write = n => n) => [header, ...rows.map(([name, id, start, end, buyIn, buyOut, stack]) =>
  [name, id, at(start), at(end), ...[buyIn, buyOut, stack, buyOut + stack - buyIn].map(write)].join(',')), ',,,,,,,'].join('\n');
const summaryOf = (ledger, id = 'p1', scale = 1) => ledgerSummary(ledger, ledger.players.find(p => p.id === id), '$', scale);

describe('ledger rules', () => {
  it.each([
    ['cents', n => n, 1],
    ['dollars with cents', n => (n / 100).toFixed(2), 1],
    ['cents only where there are any', n => n % 1000 ? (n / 100).toFixed(2) : n / 100, 1],
    ['whole dollars', n => n / 100, 100],
  ])('gives one result for a game written in %s, in any order of rows', async (_, write, scale) => {
    for (const rows of [game, [...game].reverse()]) {
      const ledger = parseLedger(sheet(rows, write));
      const report = await summaryOf(ledger, 'p1', scale);
      expect(report).toEqual({
        key: expect.any(String), label: 'PokerNow', unit: '$', hero: 'Alex', start: at('20:00'), end: at('22:30'), minutes: 120,
        buyIn: 15000, buyOut: 21500, stack: 0, net: 6500, opponents: expect.arrayContaining([{ name: 'Kim', net: -1100 }]),
      });
      const seated = await summaryOf(ledger, 'p2', scale);
      expect(seated).toMatchObject({ buyIn: 10000, buyOut: 0, stack: 4600, net: -5400, end: null, minutes: null });
      expect(seated.key).not.toBe(report.key);
    }
    await expect(summaryOf(parseLedger(sheet(game)), 'p1', 1e9)).rejects.toThrow(/exceeds the limit/);
  });

  it('gives no playing time while a seat is open or for a seat without a length', () => {
    const minutes = (...times) => parseLedger(sheet(times.map(([start, end], i) => ['Alex', 'p1', start, end, 100, 100 * i, 0]))).players[0].minutes;
    expect(minutes(['20:00', '21:00'], ['21:30', '22:00'])).toBe(90);
    expect([minutes(['20:00', '21:00'], ['21:30', '']), minutes(['20:00', '20:00'])]).toEqual([null, null]);
  });

  it('refuses rows that are incomplete or contradict each other', () => {
    const alex = ['Alex', 'p1', '20:00', '22:00', 50, 65, 10];
    const change = (cells, value) => alex.map((cell, i) => cells.includes(i) ? value : cell);
    const refused = (text, error) => expect(() => parseLedger(text), text).toThrow(error);
    for (const cells of [[0], [1]]) refused(sheet([change(cells, '')]), /incomplete/);
    refused(header + '\nAlex,p1,,,,65,10,75', /incomplete/);
    refused(header + '\nAlex,p1,,,50,,,-50', /incomplete/);
    refused(header + '\nAlex,p1,,,50,65,10', /incomplete/);
    for (const cell of [2, 3]) refused(sheet([change([cell], 'yesterday')]), /session dates/);
    for (const cell of [4, 5, 6]) refused(sheet([change([cell], -20)]), /balance/);
    // Two rows for one seat that differ in the end, the buy-in or the stack.
    for (const [cell, value] of [[3, '21:00'], [4, 60], [6, 20]]) refused(sheet([alex, change([cell], value)]), /conflicting/);
    refused(sheet([['20:00', '21:00'], ['21:00', '22:00']].map(times => ['Alex', 'p1', ...times, 6e11, 6e11, 0])), /too large/);
    refused(sheet(Array.from({ length: 502 }, (_, i) => ['P' + i, 'p' + i, '20:00', '21:00', 100, 100, 0])), /at most 501/);
    refused(header, /1 to 10,000 rows/);
    refused(header + ',net\n' + sheet([alex]).split('\n')[1] + ',25', /duplicate columns/);
    refused(sheet([alex]).replace('buy_in', 'paid'), /needs player names/);
    refused(sheet([alex]).replaceAll('A', '\0A'), /UTF-8/);
    const games = (...ids) => ids.reduce((text, id, i) => text + `\nP${i},p${i},,,50,50,0,0,${id}`, header + ',game_id');
    expect(parseLedger(games('g1', 'g1')).gameId).toBe('g1');
    refused(games('g1', 'g2'), /single game/);
  });

  it('offers only players whose seat was open during the hands of the same table and unit', () => {
    const hand = (time, more) => ({ startedAt: at(time), gameType: 'th', players: ['p1', 'p2', 'p3'].map(id => ({ id })), ...more });
    const ledger = { ...parseLedger(sheet(game)), gameId: 'g1' };
    const offered = (hands, gameId = 'g1', sheets = ledger) => {
      const log = { rawHands: hands, players: ['p1', 'p2', 'p3', 'p4'].map(id => ({ id, count: 5 })), gameId };
      const { error, matches } = matchLedger(log, sheets);
      return error || matches.map(m => [m.logId, m.count, m.verified]);
    };
    const all = [['p1', 5, true], ['p2', 5, true], ['p3', 5, true]];
    expect(offered([hand('20:30'), hand('22:00')])).toEqual(all);
    expect(offered([hand('20:30'), hand('20:40', { gameType: 'omaha', cents: false })])).toEqual(all);
    // One hand while the seat was open is enough, in any order of the log.
    for (const times of [['19:00', '20:30', '23:00'], ['23:00', '20:30', '19:00']]) expect(offered(times.map(time => hand(time)))).toEqual(all);
    // Unless both files name the table, the times have to prove the match. Robin's seat has no end.
    for (const files of [[null, ledger], ['g1', { ...ledger, gameId: undefined }]]) {
      expect(offered([hand('20:30')], ...files)).toEqual([['p1', 5, true], ['p2', 5, false], ['p3', 5, true]]);
    }
    expect(offered([hand('23:00')])).toEqual([['p2', 5, true]]);
    expect(offered([hand('19:00')])).toMatch(/do not overlap/);
    expect(offered([hand('20:30')], 'g2')).toMatch(/table IDs/);
    expect(offered([hand('20:30'), hand('20:40', { cents: false })])).toMatch(/single currency/);
    // Alex also played as p4, and the user linked both IDs.
    const [alex, ...others] = ledger.players;
    expect(offered([hand('20:30')], 'g1', { ...ledger, players: [{ ...alex, ids: ['p1', 'p4'] }, ...others] })[0]).toEqual(['p1', 10, true]);
  });

  it('recognises a ledger without times again and never mistakes it for another', async () => {
    const untimed = game.slice(1).map(([name, id, , , ...money]) => [name, id, '', '', ...money]);
    const key = async (rows, gameId, id) => (await summaryOf({ ...parseLedger(sheet(rows)), gameId }, id)).key;
    const first = await key(untimed);
    expect(await key([...untimed].reverse())).toBe(first);
    expect(new Set([first, await key(untimed, undefined, 'p2'), await key(untimed, 'g1'), await key(untimed, 'g2'), await key(untimed.slice(0, 2))]).size).toBe(5);
  });
});

function open() {
  const onScreen = vi.fn();
  const { container } = render(<UploadModal open onScreen={onScreen} onClose={vi.fn()}/>);
  const pick = (...files) => fireEvent.change(container.querySelector('input[type=file]'), { target: { files } });
  const drop = (...files) => fireEvent.drop(container.querySelector('.upload-dropzone'), { dataTransfer: { files } });
  const accept = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /Lane, Alex/ }));
    await waitFor(() => expect(onScreen).toHaveBeenCalledOnce());
    return onScreen.mock.calls[0][0];
  };
  return { pick, drop, accept, onScreen };
}

describe('PokerNow ledger picker', () => {
  it('opens a standalone ledger with explicit units and no invented hands', async () => {
    const { pick, accept } = open();
    pick(ledgerFile());
    chooseOption(await screen.findByRole('combobox', { name: 'Unit' }), 'chips');
    expect(await accept()).toMatchObject({ ledgerOnly: true, ledger: { unit: 'chips', net: 200 } });
  });

  it('shows both decimals of money and whole chips in the player list', async () => {
    const { pick } = open();
    pick(new File([header + '\nAlex,p1,,,11450,12430,0,980'], 'ledger.csv'));
    const row = await screen.findByRole('button', { name: /Alex/ });
    expect(row).toHaveTextContent('Buy-in $114.50');
    expect(row).toHaveTextContent('Net $9.80');
    chooseOption(screen.getByRole('combobox', { name: 'Unit' }), 'chips');
    expect(row).toHaveTextContent('Buy-in 11,450 chips');
    expect(row).toHaveTextContent('Net 980 chips');
  });

  it('supports dragging both exports in either order and uses matching player IDs after a rename', async () => {
    for (const reversed of [false, true]) {
      const { drop, accept } = open();
      const files = [logFile(), ledgerFile()];
      drop(...(reversed ? files.reverse() : files));
      const scan = await accept();
      expect(scan).toMatchObject({ heroLabel: 'Alex', ledger: { net: 200, minutes: 90 }, report: { absent: 0 } });
      expect(scan.rows).toHaveLength(1);
    }
  });

  it('can add a hand log after selecting the ledger', async () => {
    const { pick, accept } = open();
    pick(ledgerFile());
    await screen.findByText('Add PokerNow hand log');
    pick(logFile());
    await screen.findByText('Use log only');
    chooseOption(screen.getByRole('combobox', { name: 'Ledger amounts' }), 'major');
    expect((await accept()).ledger).toMatchObject({ net: 20000 });
  });

  it('lets a pair use another currency for the ledger and its hands', async () => {
    const { pick, accept } = open();
    const bomb = { ...log.hands[0], id: 'bomb', number: '2', bombPot: true, events: [
      { type: 1, seat: 0, value: 200 }, { type: 7, seat: 1, value: 200 }, { type: 10, seat: 1, value: 400 }].map(payload => ({ payload })) };
    pick(ledgerFile(), new File([JSON.stringify({ ...log, hands: [log.hands[0], bomb] })], 'log.json'));
    const unit = await screen.findByRole('combobox', { name: 'Unit' });
    expect(unit).toHaveTextContent('USD ($)');
    fireEvent.click(unit);
    expect(screen.queryByRole('option', { name: 'Chips' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'EUR (€)' }));
    const scan = await accept();
    expect(scan.ledger.unit).toBe('€');
    expect(scan.report.hands.map(h => [h.unit, h.replay.setup.currency])).toEqual([['€', '€']]);
    expect(scan.extras.map(h => [h.stats.net, h.stats.currency])).toEqual([[-200, '€']]);
  });

  it('keeps the chip unit of the log', async () => {
    const { pick, accept } = open();
    const chips = { ...log, hands: [{ ...log.hands[0], cents: false }] };
    pick(ledgerFile(), new File([JSON.stringify(chips)], 'log.json'));
    expect(await screen.findByText('Chips · from log')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Unit' })).toBeNull();
    expect((await accept()).ledger.unit).toBe('chips');
  });

  it('blocks cross-table pairing and keeps the hand-only fallback', async () => {
    const { pick, onScreen } = open();
    pick(logFile());
    await screen.findByText('Add PokerNow ledger CSV');
    pick(ledgerFile(otherTable));
    expect(await screen.findByRole('alert')).toHaveTextContent('table IDs');
    expect(onScreen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Use log only'));
    fireEvent.click(await screen.findByText('Alex'));
    await waitFor(() => expect(onScreen).toHaveBeenCalledOnce());
    expect(onScreen.mock.calls[0][0].ledger).toBeUndefined();
  });

  it('retains the single-file flow when an extra file is invalid', async () => {
    const { pick } = open();
    pick(logFile());
    await screen.findByText('Add PokerNow ledger CSV');
    pick(logFile());
    await screen.findByText('Import one hand history at a time. A PokerNow log can be paired with its ledger.');
    expect(screen.getByText('All hands')).toBeVisible();
  });

  it('keeps the ledger accessible when no playable hands survived screening', async () => {
    const { pick, accept, onScreen } = open();
    const invalid = { ...log, hands: [{ ...log.hands[0], events: [{ payload: { type: 10, seat: 0, value: 150 } }] }] };
    pick(new File([JSON.stringify(invalid)], 'log.json'), ledgerFile());
    chooseOption(await screen.findByRole('combobox', { name: 'Ledger amounts' }), 'major');
    fireEvent.click(await screen.findByRole('button', { name: /Lane, Alex/ }));
    expect(await screen.findByText(/No playable hands/)).toBeVisible();
    expect(onScreen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove hand log' }));
    expect(await accept()).toMatchObject({ ledgerOnly: true, ledger: { net: 20000 } });
  });

  it('keeps the currency and scale while other files come and go', async () => {
    const { pick, accept } = open();
    const menus = async () => [await screen.findByRole('combobox', { name: 'Unit' }),
      screen.getByRole('combobox', { name: 'Ledger amounts' })].map(menu => menu.textContent);
    pick(ledgerFile());
    chooseOption(await screen.findByRole('combobox', { name: 'Unit' }), '€');
    chooseOption(screen.getByRole('combobox', { name: 'Ledger amounts' }), 'major');
    pick(new File(['notes'], 'notes.txt'));
    await screen.findByText(/doesn't look like a hand history/);
    expect(await menus()).toEqual(['EUR (€)', '100 = €100']);
    pick(logFile());
    fireEvent.click(await screen.findByRole('button', { name: 'Remove hand log' }));
    await screen.findByText('Add PokerNow hand log');
    expect(await menus()).toEqual(['EUR (€)', '100 = €100']);
    expect((await accept()).ledger).toMatchObject({ unit: '€', net: 20000 });
  });

  it('starts another ledger in dollars and cents', async () => {
    const { pick } = open();
    pick(ledgerFile());
    chooseOption(await screen.findByRole('combobox', { name: 'Unit' }), '€');
    chooseOption(screen.getByRole('combobox', { name: 'Ledger amounts' }), 'major');
    fireEvent.click(screen.getByText('Different file'));
    pick(ledgerFile());
    expect(await screen.findByRole('combobox', { name: 'Unit' })).toHaveTextContent('USD ($)');
    expect(screen.getByRole('combobox', { name: 'Ledger amounts' })).toHaveTextContent('100 = $1');
  });
});
