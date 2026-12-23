import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { validRecord } from '../../backend/src/lib/bankroll.ts';
import { UploadModal } from './UploadModal.jsx';
import { isLedger, parseLedger, ledgerSummary, matchLedger } from './ledgerImport.js';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

const header = 'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net';
const first = '"Lane, Alex",p1,2026-05-14T20:30:00.000Z,2026-05-14T21:00:00.000Z,5000,5700,0,700';
const second = 'Alex,p1,2026-05-14T21:30:00.000Z,2026-05-14T22:30:00.000Z,4000,3500,0,-500';
const other = 'Robin,p2,2026-05-14T20:30:00.000Z,,10000,,9800,-200';
const csv = '\uFEFF' + [header, first, second, other].join('\r\n');
const log = {
  gameId: 'pglTest', playerId: 'p1',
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
const logFile = () => new File([JSON.stringify(log)], 'poker_now_log_pglTest.json');
const ledgerFile = (name = 'poker_now_ledger_pglTest.csv') => new File([csv], name);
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

  it('rejects impossible pairings even with matching display names', () => {
    const inputs = { rawHands: log.hands, players: [{ name: 'Robin', id: 'someoneElse' }] };
    expect(matchLedger(inputs, parseLedger(csv)).error).toMatch(/No player IDs/);
    const stale = parseLedger(csv.replaceAll('2026-', '2025-'));
    expect(matchLedger({ ...inputs, players: [{ id: 'p1' }] }, stale).error).toMatch(/times/);
    const missing = { rawHands: [{ ...log.hands[0], startedAt: undefined }], players: [{ id: 'p1' }] };
    expect(matchLedger(missing, parseLedger(csv)).matches[0].verified).toBe(false);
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
    fireEvent.change(await screen.findByRole('combobox', { name: 'Unit' }), { target: { value: 'chips' } });
    expect(await accept()).toMatchObject({ ledgerOnly: true, ledger: { unit: 'chips', net: 200 } });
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
    fireEvent.change(screen.getByRole('combobox', { name: 'Ledger amounts' }), { target: { value: 'major' } });
    expect((await accept()).ledger).toMatchObject({ net: 20000 });
  });

  it('blocks cross-table pairing and keeps the hand-only fallback', async () => {
    const { pick, onScreen } = open();
    pick(logFile());
    await screen.findByText('Add PokerNow ledger CSV');
    pick(ledgerFile('poker_now_ledger_pglOther.csv'));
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
    await screen.findByText('Choose one hand history and one PokerNow ledger.');
    expect(screen.getByText('All hands')).toBeVisible();
  });

  it('keeps the ledger accessible when no playable hands survived screening', async () => {
    const { pick, accept, onScreen } = open();
    const invalid = { ...log, hands: [{ ...log.hands[0], events: [{ payload: { type: 10, seat: 0, value: 150 } }] }] };
    pick(new File([JSON.stringify(invalid)], 'log.json'), ledgerFile());
    fireEvent.click(await screen.findByRole('button', { name: /Lane, Alex/ }));
    expect(await screen.findByText(/No playable hands/)).toBeVisible();
    expect(onScreen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove hand log' }));
    expect((await accept()).ledgerOnly).toBe(true);
  });
});
