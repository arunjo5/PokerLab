import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import { UploadModal } from './UploadModal.jsx';
import { renderModal } from './uploadTestHarness.jsx';

afterEach(() => vi.unstubAllGlobals());

const DIR = 'src/__fixtures__/handhistory/';
const spec = (name) => fs.readFileSync(DIR + name, 'utf8');
const card = (s) => ({ v: s[0], s: s[1] });

// heads-up fold-out; `collected` disagreeing with the $4 pot fails reconciliation
const starsHand = (id, at, collected) => `PokerStars Hand #${id}:  Hold'em No Limit ($1/$2 USD) - ${at} ET
Table 'Zeta' 6-max Seat #1 is the button
Seat 1: ann ($200 in chips)
Seat 2: bo ($200 in chips)
ann: posts small blind $1
bo: posts big blind $2
*** HOLE CARDS ***
Dealt to ann [As Kd]
ann: raises $4 to $6
bo: folds
Uncalled bet ($4) returned to ann
ann collected $${collected} from pot
*** SUMMARY ***
Total pot $${collected} | Rake $0
Seat 1: ann (button) collected ($${collected})
Seat 2: bo (big blind) folded before Flop
`;
const starsLog = (second) => starsHand('21', '2026/01/01 1:00:00', 4) + '\n' + starsHand('22', '2026/01/01 1:05:00', second);

const PN_CSV = 'entry,at,order\n'
  + '"-- starting hand #1 (id: a1)  No Limit Texas Hold\'em (dealer: ""bob @ b1"") --",2026-09-15T18:44:06.093Z,100\n'
  + '"Player stacks: #1 ""tim @ t1"" (500) | #2 ""bob @ b1"" (500)",2026-09-15T18:44:06.093Z,101\n'
  + '"-- ending hand #1 --",2026-09-15T18:44:07.093Z,102\n';

const PN_JSON = JSON.stringify({
  playerId: 'p_ann',
  hands: [{
    number: '7', gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100,
    players: [{ seat: 0, id: 'p_ann', name: 'ann', stack: 10000 }, { seat: 1, id: 'p_bo', name: 'bo', stack: 10000 }],
    events: [{ payload: { type: 10, seat: 0, value: 150 } }],
  }],
});

function dropFile(container, text, name = 'hand-history.txt', type = 'text/plain') {
  const file = new File([text], name, { type });
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
}

async function openHands(container, text, pick, name, type) {
  dropFile(container, text, name, type);
  await screen.findByText(/players? in this log/);
  fireEvent.click(screen.getByText(pick).closest('button'));
  return screen.findByPlaceholderText(/Type a hand number/);
}

// '#n' text matches both a chip and a hand row; keep only the row
const handRow = (n) => screen.queryAllByText('#' + n)
  .map((el) => el.closest('button.upload-hand-row')).find(Boolean);
const playerRow = (name) => screen.getByText(name).closest('button');

describe('UploadModal hand-history intake', () => {
  it('reads a PokerStars .txt log and reaches the player phase', async () => {
    const { container } = renderModal();
    dropFile(container, spec('stars-multi.txt'), 'stars-multi.txt', 'text/plain');
    await screen.findByText(/players in this log/);
    expect(container.querySelector('.upload-found')).toHaveTextContent('12 players in this log');
    expect(within(playerRow('lena')).getByText('10 hands')).toBeInTheDocument();
    expect(within(playerRow('wes')).getByText('3 hands')).toBeInTheDocument();
    expect(within(playerRow('All hands')).getByText('10 hands')).toBeInTheDocument();
  });

  it('counts knockout tournament hands, whose seat lines show a bounty', async () => {
    const { container } = renderModal();
    const knockout = `PokerStars Hand #31: Tournament #99, $2.50+$2.50+$0.50 USD Hold'em No Limit - Level I (10/20) - 2026/01/01 2:00:00 ET
Table '99 1' 9-max Seat #1 is the button
Seat 1: ann (1500 in chips, $2.50 bounty)
Seat 2: bo (1500 in chips, $2.50 bounty)
ann: posts small blind 10
bo: posts big blind 20
*** HOLE CARDS ***
Dealt to ann [As Kd]
ann: raises 40 to 60
bo: folds
Uncalled bet (40) returned to ann
ann collected 40 from pot
*** SUMMARY ***
Total pot 40 | Rake 0
Seat 1: ann (button) collected (40)
Seat 2: bo (big blind) folded before Flop
`;
    dropFile(container, starsLog(4) + '\n' + knockout);
    await screen.findByText(/players in this log/);
    expect(within(playerRow('All hands')).getByText('3 hands')).toBeInTheDocument();
  });

  it('opens a file with nothing but All-In or Fold hands', async () => {
    const { container, onScreen } = renderModal();
    dropFile(container, starsLog(4).replaceAll('PokerStars Hand #', 'Poker Hand #AF'));
    await screen.findByText(/players in this log/);
    fireEvent.click(playerRow('ann'));
    await waitFor(() => expect(onScreen).toHaveBeenCalled());
    expect(onScreen.mock.calls[0][0]).toMatchObject({ rows: [], extras: [{ stats: { net: 200 } }, { stats: { net: 200 } }] });
  });

  it('accepts a PokerStars .txt with no MIME type', async () => {
    const { container } = renderModal();
    dropFile(container, spec('stars-general.txt'), 'stars-general.txt', '');
    await screen.findByText(/players in this log/);
    expect(screen.getByText('cleo')).toBeInTheDocument();
    expect(screen.getByText('eli')).toBeInTheDocument();
  });

  it('keeps the euro sign and accents of a Windows-1252 file', async () => {
    const { container } = renderModal();
    const text = starsHand('21', '2012/12/14 1:00:00', 4).replaceAll('$', '€').replaceAll('ann', 'René');
    const bytes = Uint8Array.from(text, c => c === '€' ? 0x80 : c.charCodeAt(0));
    await openHands(container, bytes, 'René');
    expect(within(handRow(1)).getByText('€1/€2')).toBeInTheDocument();
  });

  it('does not take a UTF-8 file that ends inside a character for another encoding', async () => {
    const { container } = renderModal();
    const bytes = new TextEncoder().encode(starsHand('21', '2012/12/14 1:00:00', 4).replaceAll('$', '€').replaceAll('ann', 'René') + 'Table €');
    await openHands(container, bytes.slice(0, -1), 'René');
    expect(within(handRow(1)).getByText('€1/€2')).toBeInTheDocument();
  });

  it('still reads a PokerNow csv carried in a .txt file', async () => {
    const { container } = renderModal();
    dropFile(container, PN_CSV, 'pokernow.txt', 'text/plain');
    await screen.findByText(/players in this log/);
    expect(screen.getByText('tim')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
  });

  it('still reads a PokerNow json export', async () => {
    const { container } = renderModal();
    await openHands(container, PN_JSON, 'ann', 'export.json', 'application/json');
    expect(screen.getByText(/· 1 hand/)).toBeInTheDocument();
    expect(handRow(7)).toBeTruthy();
  });

  // Only PokerNow numbers the hands of one game from 1 and exports one game per file.
  it.each([[starsLog(4), true, 1], [PN_JSON, false, 7]])('passes on whether a file is a PokerNow log', async (text, textHistory, firstHand) => {
    const { container, onScreen } = renderModal();
    await openHands(container, text, 'ann');
    expect(onScreen.mock.calls[0][0]).toMatchObject({ textHistory, firstHand });
  });

  it('rejects an unsupported extension without reading the file', () => {
    const created = vi.fn();
    vi.stubGlobal('FileReader', class { constructor() { created(); } readAsText() {} });
    const { container } = renderModal();
    dropFile(container, spec('stars-general.txt'), 'hand-history.pdf', 'application/pdf');
    expect(screen.getByText(/That's a \.PDF file — hand histories are \.json, \.csv or \.txt\./)).toBeInTheDocument();
    expect(created).not.toHaveBeenCalled();
    expect(screen.getByText(/Drag a log here/)).toBeInTheDocument();
  });

  it('shows the hand-history failure copy for junk text', async () => {
    const { container } = renderModal();
    dropFile(container, 'just some notes I typed\nnothing to see', 'notes.txt', 'text/plain');
    await screen.findByText(/This doesn't look like a hand history\. Export the hand log from PokerNow, PokerStars or GGPoker and try again\./);
    expect(screen.getByText(/Drag a log here/)).toBeInTheDocument();
  });

  it.each([
    ["PokerStars Zoom Hand Nr. 21:  Hold'em No Limit ($0.01/$0.02) - 05.01.2024 4:00:22 ET\nPlatz 1: ann ($2 in Chips)", /doesn't look like a hand history/],
    ["PokerStars Hand #21:  Hold'em No Limit ($0.01/$0.02) - 2024/01/05 4:00:22 ET\nPlatz 1: ann ($2 in Chips)", /didn't contain any complete hands/],
  ])('says that a hand history in another language cannot be read', async (text, message) => {
    const { container } = renderModal();
    dropFile(container, text);
    expect(await screen.findByText(message)).toHaveTextContent('PokerStars and GGPoker files must be in English.');
  });

  it('says nothing about languages for a PokerNow file without hands', async () => {
    const { container } = renderModal();
    dropFile(container, JSON.stringify({ hands: [] }), 'export.json', 'application/json');
    expect((await screen.findByText(/didn't contain any complete hands/)).textContent).toMatch(/the full hand log\.$/);
  });

  it('offers all three extensions on the dropzone', () => {
    const { container } = renderModal();
    expect([...container.querySelectorAll('.upload-drop-sub .mono')].map((el) => el.textContent))
      .toEqual(['.json', '.csv', '.txt']);
    expect(container.querySelector('input[type="file"]').getAttribute('accept'))
      .toBe('.json,.csv,.txt,application/json,text/csv,text/plain');
  });

  it('says that hand histories are imported one at a time', async () => {
    const { container } = renderModal();
    const files = [1, 2].map(n => new File([starsLog(4)], `table-${n}.txt`, { type: 'text/plain' }));
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files } });
    expect(await screen.findByText(/^Import one hand history at a time/)).toBeInTheDocument();
  });

  it('titles the dialog Import hand history', () => {
    renderModal();
    expect(screen.getByRole('dialog', { name: 'Import hand history' })).toBeInTheDocument();
    expect(screen.getByText('Import hand history')).toBeInTheDocument();
  });
});

describe('UploadModal hand-history hands', () => {
  it('lists a picked player\'s hands numbered 1..N', async () => {
    const { container } = renderModal();
    await openHands(container, spec('stars-multi.txt'), 'lena', 'stars-multi.txt', 'text/plain');
    expect(screen.getByText(/· 10 hands/)).toBeInTheDocument();
    expect(screen.getByText('#1–#10')).toBeInTheDocument();
    const nums = [...container.querySelectorAll('.upload-hand-row .upload-hand-num')].map((el) => el.textContent);
    expect(nums).toEqual(['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8', '#9', '#10']);
  });

  it('names a hand by the number the site gave it and keeps positions for picking', async () => {
    const { container, onScreen } = renderModal();
    await openHands(container, spec('stars-multi.txt'), 'lena', 'stars-multi.txt', 'text/plain');
    const { rows } = onScreen.mock.calls[0][0];
    expect(rows.slice(0, 2).map(h => [h.number, h.name])).toEqual([[1, 'Hand #109673533027'], [2, 'Hand #109673554313']]);
    fireEvent.click(screen.getByRole('button', { name: 'Preview hand #2' }));
    expect(screen.getByRole('heading', { name: 'Hand #109673554313' })).toBeVisible();
  });

  it('lists only the hands a late-arriving player was dealt into', async () => {
    const { container } = renderModal();
    await openHands(container, spec('stars-multi.txt'), 'wes', 'stars-multi.txt', 'text/plain');
    expect(screen.getByText(/· 3 hands/)).toBeInTheDocument();
    expect(screen.getByText('#8–#10')).toBeInTheDocument();
    expect(handRow(1)).toBeFalsy();
    expect([8, 9, 10].map(handRow).every(Boolean)).toBe(true);
  });

  it('shows stakes and separates hole cards from the board on a cash hand row', async () => {
    const { container } = renderModal();
    await openHands(container, spec('gg-cash.txt'), 'Hero', 'gg-cash.txt', 'text/plain');
    const row = handRow(1);
    expect(within(row).getByText('$0.25/$0.5')).toBeInTheDocument();
    expect(within(row).getByText(/6 players · Hero/)).toBeInTheDocument();
    expect(within(row).getByRole('img', { name: /Your hand · A of diamonds, K of hearts/ })).toBeVisible();
    expect([...row.querySelectorAll('.card-chip-rank')].map((el) => el.textContent))
      .toEqual(['A', 'K', '3', '3', '10', '7', 'K']);
  });

  it('shows chip stakes, not dollars, on a tournament hand row', async () => {
    const { container } = renderModal();
    await openHands(container, spec('gg-tourney.txt'), 'Hero', 'gg-tourney.txt', 'text/plain');
    const stakes = within(handRow(1)).getByText('300/600');
    expect(stakes).toBeInTheDocument();
    expect(stakes.textContent).not.toContain('$');
  });

  it('saves the hero cards from a GGPoker log', async () => {
    const { container, onConfirm } = renderModal();
    await openHands(container, spec('gg-cash.txt'), 'Hero', 'gg-cash.txt', 'text/plain');
    fireEvent.click(handRow(1));
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 hand' }));
    const [hand] = onConfirm.mock.calls[0][0];
    expect(hand.summary.heroCards).toEqual([card('Ad'), card('Kh')]);
    const { replay } = hand;
    expect(replay.setup.seats[replay.hero].name).toBe('Hero');
    expect(replay.setup.seats[replay.hero].cards).toEqual([card('Ad'), card('Kh')]);
  });

  it('saves a tournament hand with its per-seat ante', async () => {
    const { container, onConfirm } = renderModal();
    await openHands(container, spec('gg-tourney.txt'), 'Hero', 'gg-tourney.txt', 'text/plain');
    fireEvent.click(handRow(1));
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 hand' }));
    const { replay } = onConfirm.mock.calls[0][0][0];
    expect(replay.setup.antes).toEqual([0, 0, 600, 0]); // big-blind ante, Hero in the bb
    expect(replay.setup.cents).toBe(false);
    expect(replay.setup.seats[2].name).toBe('Hero');
  });
});

describe('UploadModal owner of a text history', () => {
  it.each([['bo', 'ann'], ['ann', null], ['All hands', null]])('names it only when another seat is chosen: %s', async (pick, owner) => {
    const { container, onScreen } = renderModal();
    await openHands(container, starsLog(4), pick, 'stars.txt', 'text/plain');
    expect(onScreen.mock.calls[0][0]).toMatchObject({ owner, textHistory: true });
  });

  it('accepts a second nickname of the owner and files without hole cards', async () => {
    const { container, onScreen, unmount } = renderModal();
    const renamed = starsHand('23', '2026/01/01 1:10:00', 4).replaceAll('ann', 'ann_2');
    await openHands(container, starsLog(4) + '\n' + renamed, 'ann_2', 'stars.txt', 'text/plain');
    expect(onScreen.mock.calls[0][0].owner).toBeNull();
    unmount();
    const next = renderModal();
    await openHands(next.container, spec('stars-multi.txt'), 'wes', 'stars-multi.txt', 'text/plain');
    expect(next.onScreen.mock.calls[0][0].owner).toBeNull();
  });
});

describe('UploadModal file of two names', () => {
  it('names the other owner of the hole cards', async () => {
    const { container } = renderModal();
    dropFile(container, starsLog(4) + '\n' + starsHand('23', '2026/01/02 1:00:00', 4).replaceAll('ann', 'zoe'));
    expect(await screen.findByText(/also shows the hole cards of zoe\. If that’s you too, import it again/)).toBeInTheDocument();
    expect(playerRow('ann')).toHaveTextContent('you');
  });

  it.each([['one owner', starsLog(4)], ['no hole cards', spec('stars-multi.txt')]])('says nothing for a file with %s', async (_, text) => {
    const { container } = renderModal();
    dropFile(container, text);
    await screen.findByText(/players in this log/);
    expect(screen.queryByText(/also shows the hole cards/)).toBeNull();
  });
});

describe('UploadModal sittings', () => {
  async function scan(text, pick = 'ann') {
    vi.stubGlobal('crypto', webcrypto);
    const onScreen = vi.fn();
    const { container, unmount } = render(<UploadModal open account="account" onScreen={onScreen} onClose={() => {}}/>);
    dropFile(container, text, 'stars.txt');
    await screen.findByText(/players? in this log/);
    fireEvent.click(screen.getByText(pick).closest('button'));
    await waitFor(() => expect(onScreen).toHaveBeenCalledOnce());
    unmount();
    return onScreen.mock.calls[0][0];
  }
  const later = starsHand('23', '2026/01/02 1:00:00', 4);

  it('gives every sitting of a text history its own session', async () => {
    const { sittings, gameKey } = await scan(starsLog(4) + '\n' + later);
    expect(sittings.map(s => [s.hands.map(h => h.handId), s.at.slice(0, 10)])).toEqual([
      [['21', '22'], '2026-01-01'], [['23'], '2026-01-02']]);
    // The ids are those of the single files, so a file saved before keeps its session.
    expect(sittings[0].id).toBe(gameKey);
    expect(sittings[0].id).toBe((await scan(starsLog(4))).gameKey);
    expect(sittings[1].id).toBe((await scan(later)).gameKey);
  });

  it('keeps hands that count for money only in the evening they were dealt in', async () => {
    const omaha = (id, at) => starsHand(id, at, 4).replace("Hold'em No Limit", 'Omaha Pot Limit');
    const { sittings } = await scan([omaha('20', '2026/01/01 0:50:00'), starsLog(4), omaha('31', '2026/01/02 1:10:00'), later, omaha('32', '2026/01/04 1:00:00')].join('\n'));
    expect(sittings.map(s => [s.at, s.hands.map(h => h.handId), s.extras.map(h => h.handId)])).toEqual([
      ['2026-01-01T05:50:00.000Z', ['21', '22'], ['20']],
      ['2026-01-02T06:00:00.000Z', ['23'], ['31']],
      ['2026-01-04T06:00:00.000Z', [], ['32']]]);
  });

  it('gives a file of nothing but All-In or Fold hands a session', async () => {
    const { gameKey, report, extras } = await scan(starsLog(4).replaceAll('PokerStars Hand #', 'Poker Hand #AF'));
    expect([report.hands.length, extras.length]).toEqual([0, 2]);
    expect(gameKey).toMatch(/^s\w+/);
  });

  it('leaves a file with one sitting as it was', async () => {
    expect((await scan(starsLog(4))).sittings).toBeUndefined();
  });
});

describe('UploadModal unreadable hands', () => {
  it('notes the hands it had to drop', async () => {
    const { container } = renderModal();
    await openHands(container, starsLog(9), 'ann', 'stars.txt', 'text/plain');
    const note = container.querySelector('.upload-skipped');
    expect(note).toHaveTextContent('1 hand couldn’t be read');
    expect(screen.getByText(/· 1 hand/)).toBeInTheDocument();
    expect(handRow(1)).toBeTruthy();
    expect(handRow(2)).toBeFalsy();
  });

  it('leaves the note out when every hand reads cleanly', async () => {
    const { container } = renderModal();
    await openHands(container, starsLog(4), 'ann', 'stars.txt', 'text/plain');
    expect(container.querySelector('.upload-skipped')).toBeNull();
    expect(screen.getByText(/· 2 hands/)).toBeInTheDocument();
    expect([1, 2].map(handRow).every(Boolean)).toBe(true);
  });
});
