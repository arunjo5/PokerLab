import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SessionSave } from './SessionSave.jsx';

const hands = Array.from({ length: 237 }, (_, i) => ({ id: 'local-' + i, handId: 'deal-' + i }));
const ranking = hands.slice(40, 62);
function dialog(remaining, pro = true, { stored = [], prior } = {}) {
  const persist = vi.fn();
  const temporary = {
    remaining, persist, session: { label: 'hands_game_pglABC123.json', at: '2026-11-23T18:00:00Z' },
    stored: new Map(), flags: new Map(),
    scan: { gameKey: 'game', report: { hands, ranked: ranking }, ledger: prior && { key: 'old', net: 1000 } },
  };
  vi.stubGlobal('fetch', vi.fn(async url => ({ ok: true, json: async () =>
    url.startsWith('/api/bankroll') ? { records: [prior] } : { existing: stored.map(r => r.handId), stored } })));
  render(<SessionSave temporary={temporary} pro={pro} onClose={() => {}}/>);
  return persist;
}
const submit = () => screen.getByRole('button', { name: 'Save session' });
afterEach(() => vi.unstubAllGlobals());

it('selects the whole playable sample by default and avoids generated filenames', async () => {
  const persist = dialog(10000);
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(screen.getByLabelText('Session name').value).toContain('Nov 23');
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection).toEqual(hands);
});

it('deducts only new replays and keeps existing flag data', async () => {
  const item = { handId: hands[0].handId, id: 'previous', reviewFlags: { 0: true } };
  const persist = dialog(236, true, { stored: [item] });
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection).toEqual(hands.slice(1));
  expect(persist.mock.calls[0][0].known.get(hands[0].id)).toEqual(item);
});

it.each([[true, 22], [false, 5]])('uses the available key hands when the whole session will not fit (Pro %s)', async (pro, n) => {
  const persist = dialog(22, pro);
  expect(await screen.findByLabelText(/Key hands/)).toBeChecked();
  expect(screen.getByLabelText(/All my hands/)).toBeDisabled();
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection).toEqual(ranking.slice(0, n));
});

it('allows statistics at capacity and disables replay choices', async () => {
  const persist = dialog(0);
  expect(await screen.findByLabelText(/Statistics only/)).toBeChecked();
  expect(screen.getByRole('button', { name: /Choose hands/ })).toBeDisabled();
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection).toEqual([]);
});

it('requires confirmation before relinking an existing bankroll entry', async () => {
  const persist = dialog(237, true, { prior: { sessionId: 'other', label: 'Earlier game', net: 1000 } });
  const consent = await screen.findByLabelText(/Update the existing bankroll entry/);
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  fireEvent.click(submit());
  expect(persist).toHaveBeenCalledOnce();
});
