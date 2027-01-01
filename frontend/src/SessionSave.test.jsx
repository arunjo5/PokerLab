import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SessionSave } from './SessionSave.jsx';
import { SavePlayers } from './PlayerManager.jsx';
import { screenFile } from './sessionScreen.js';

const hands = Array.from({ length: 237 }, (_, i) => ({ id: 'local-' + i, handId: 'deal-' + i, seat: { name: 'Ann' } }));
const ranking = hands.slice(40, 62);
function dialog(remaining, pro = true, { stored = [], prior, sessions, plan = pro ? 'pro' : 'free', ledger = { key: 'old', net: 1000 }, limited,
  receipt, label = 'hands_game_pglABC123.json', flags = new Map(), ranked = ranking, ...file } = {}) {
  const persist = vi.fn();
  const temporary = {
    remaining, persist, receipt, session: { label, at: '2026-11-23T18:00:00Z' },
    stored: new Map(), flags,
    scan: { gameKey: 'game', report: { hands, ranked }, ledger: prior && ledger, ...file },
  };
  vi.stubGlobal('fetch', vi.fn(async url => limited ?
    { ok: false, status: 429, headers: new Headers({ 'Retry-After': String(limited) }), json: async () => ({}) } : { ok: true, json: async () =>
      url.startsWith('/api/bankroll') ? { plan, records: [prior] } :
        { existing: stored.map(r => r.handId), stored, sessions } }));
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

it('says how many of the hands you played the report covers', async () => {
  dialog(10000);
  expect(screen.getByText(/covers all 237 hands you played/)).toBeInTheDocument();
  cleanup();
  dialog(10000, true, { extras: Array(12).fill({}), skipped: 2, other: 1 });
  expect(screen.getByText(/Your report covers/)).toHaveTextContent('covers 249 of the 252 hands you played as Ann. 12 hands count toward the net result only');
  await screen.findByLabelText(/All my hands/);
});

it('names the first hand of a log that starts part way through the game', async () => {
  dialog(10000, true, { firstHand: 285 });
  expect(screen.getByText(/Your report covers/)).toHaveTextContent('covers all 237 hands you played as Ann from hand #285 on.');
  await screen.findByLabelText(/All my hands/);
});

it('sends a name the API accepts after cutting a long file name or pasting a tab', async () => {
  const persist = dialog(10000, true, { label: 'a'.repeat(99) + '\u{1F0CF} game.csv' });
  await screen.findByLabelText(/All my hands/);
  const name = screen.getByLabelText('Session name');
  expect(name).toHaveValue('a'.repeat(99));
  fireEvent.change(name, { target: { value: 'Friday\tgame' } });
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].label).toBe('Friday game');
});

it('names the player whose results are about to be saved', async () => {
  dialog(10000);
  expect(await screen.findByText(/Your report covers/)).toHaveTextContent('all 237 hands you played as Ann.');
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

it('says that a file of several sittings becomes several sessions', async () => {
  dialog(10000, true, { sittings: [{ hands: hands.slice(0, 100) }, { hands: hands.slice(100) }] });
  expect(await screen.findByText(/They come from 2 sittings. Each new one becomes its own session/)).toBeVisible();
  // the first date would end up in the name of every session
  expect(screen.getByLabelText('Session name')).toHaveValue('Session');
  cleanup();
  // so would the name of an evening that is already saved
  dialog(10000, true, { sittings: [{ hands }, { hands: [] }], sessions: [{ id: 'one', label: 'June · Jun 1, 2026 UTC' }] });
  await screen.findByLabelText(/All my hands/);
  expect(screen.getByLabelText('Session name')).toHaveValue('Session');
  cleanup();
  dialog(10000, true, { sittings: [{ hands }, { hands: [] }], extras: Array(12).fill({}) });
  expect(await screen.findByText(/Your report covers/))
    .toHaveTextContent(/covers all 249 hands you played as Ann\. They come from 2 sittings\. .+ 12 hands count toward the net result only/);
});

it.each([[undefined, true], [hands, false]])('says when opponent stats depend on the kept replays', async (table, shown) => {
  dialog(100, true, { table });
  const text = (await screen.findByText(/Only new replays count toward the hand limit/)).textContent;
  expect(text.includes('Opponent stats use only the replays you keep.')).toBe(shown);
});

it.each([
  ['a new ID', { name: 'Bo', group: 'b', isSelf: true }, false],
  ['a saved opponent', { name: 'Bo', profileId: 'bo', isSelf: true }, true],
])('asks before %s joins the player that is already saved as you', async (_, seat, linkSelf) => {
  const profiles = [{ id: 'bo', name: 'Bo' }, { id: 'me', name: 'Ann', isSelf: true }];
  const persist = dialog(10000, true, { profiles, people: [{ name: 'Cat', group: 'c' }, seat] });
  const consent = await screen.findByLabelText(/I played as Bo/);
  expect(screen.getByText(/You’re saved as Ann so far/)).toBeVisible();
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0]).toMatchObject({ linkSelf });
});

it('says how to add up both seats when the user is in the file under two IDs', async () => {
  const me = { id: 'me', name: 'Ann', isSelf: true }, seat = { name: 'Bo', profileId: 'bo', isSelf: true };
  dialog(10000, true, { profiles: [me], people: [{ name: 'Ann', profileId: 'me', isSelf: true }, seat] });
  expect(await screen.findByText(/If you used both IDs in this game, import it again after saving/)).toBeVisible();
  cleanup();
  dialog(10000, true, { profiles: [me], people: [seat] });
  expect(await screen.findByLabelText(/I played as Bo/)).toBeVisible();
  expect(screen.queryByText(/If you used both IDs/)).toBeNull();
});

it('does not ask again after a partial save, but still names the confirmed opponent to the server', async () => {
  const profiles = [{ id: 'me', name: 'Ann', isSelf: true }], people = [{ name: 'Bo', profileId: 'bo', isSelf: true }];
  const persist = dialog(10000, true, { profiles, people, receipt: { session: { id: 'game', label: 'Wed' } } });
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(screen.queryByLabelText(/I played as/)).toBeNull();
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0]).toMatchObject({ linkSelf: true });
});

it('asks before All hands makes the exporter the user', async () => {
  const people = [{ name: 'Bo', group: 'b', isSelf: false }, { name: 'Ann', group: 'a', isSelf: false }];
  const persist = dialog(10000, true, { isAll: true, seat: 'a', people });
  const consent = await screen.findByLabelText(/I played as Ann/);
  expect(screen.queryByText(/You’re saved as/)).toBeNull();
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0]).toMatchObject({ linkSelf: false });
});

it.each([
  ['All hands finds the own player', [{ id: 'me', isSelf: true }], [{ isSelf: true, profileId: 'me' }, { group: 'c' }], { isAll: true, seat: 'me' }],
  ['the seat is already linked', [{ id: 'me', isSelf: true }], [{ isSelf: true, profileId: 'me' }, { group: 'c' }]],
  ['nobody is saved as you yet', [{ id: 'bo' }], [{ isSelf: true, profileId: 'bo' }]],
])('does not ask when %s', async (_, profiles, people, file) => {
  dialog(10000, true, { profiles, people, ...file });
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(screen.queryByLabelText(/I played as/)).toBeNull();
  expect(submit()).toBeEnabled();
});

it('asks before it replaces the entries of two IDs that were linked later', async () => {
  const prior = { sessionId: 'game', label: 'Laptop', net: 1000 };
  const persist = dialog(237, true, { prior, ledger: { key: 'old', aliases: ['phone'], net: 1000 } });
  expect(submit()).toBeDisabled();
  fireEvent.click(await screen.findByLabelText(/Replace the 2 bankroll entries/));
  fireEvent.click(submit());
  expect(persist).toHaveBeenCalledOnce();
  // Saving compares both with what is stored by then.
  expect(persist.mock.calls[0][0]).toMatchObject({ prior, spare: [prior] });
});

it('names every entry that would be replaced', async () => {
  dialog(237, true, { prior: { sessionId: 'game', label: 'Laptop', unit: '€', buyIn: 20000, net: -3000 },
    ledger: { key: 'old', aliases: ['phone'], unit: '$', buyIn: 30000, net: 7000 } });
  const entry = 'Laptop (buy-in €200.00, net −€30.00)';
  const consent = await screen.findByLabelText(/Replace the 2 bankroll entries/);
  expect(consent.closest('label')).toHaveTextContent('Replace the 2 bankroll entries for this game, ' + entry + ' and ' + entry +
    ', with this ledger (buy-in $300.00, net +$70.00). This changes the unit from Cash (€) to Cash ($).');
});

it('requires confirmation before relinking an existing bankroll entry', async () => {
  const persist = dialog(237, true, { prior: { sessionId: 'other', label: 'Earlier game', net: 1000 } });
  const consent = await screen.findByLabelText(/Update the existing bankroll entry/);
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  fireEvent.click(submit());
  expect(persist).toHaveBeenCalledOnce();
});

it('asks before the seat of someone else in a text history counts as the user', async () => {
  const persist = dialog(237, true, { owner: 'ann', heroLabel: 'bo' });
  const consent = await screen.findByLabelText(/hole cards of ann. Count bo’s hands as my own results/);
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  fireEvent.click(submit());
  expect(persist).toHaveBeenCalledOnce();
});

const saved = [{ id: 'a', label: 'Monday', handIds: ['deal-0', 'deal-1'] }, { id: 'b', label: 'Tuesday', handIds: ['deal-9'] }];
const sittings = split => [{ hands: hands.slice(0, split), extras: [] }, { hands: hands.slice(split), extras: [] }];
const moneyOnly = [{ handId: 'deal-9' }];
it.each([
  ['a file', {}],
  ['one of its sittings', { sittings: sittings(100) }],
  ['a file whose link to one of them is a money-only hand', { report: { hands: hands.slice(0, 2), ranked: [] }, extras: moneyOnly }],
  ['a sitting with such a link', { sittings: [{ hands: hands.slice(0, 2), extras: moneyOnly }, { hands: hands.slice(20), extras: [] }] }],
])('asks before %s combines several saved sessions', async (_, options) => {
  const persist = dialog(237, true, { textHistory: true, sessions: saved, ...options });
  const consent = await screen.findByLabelText(/Combine 2 saved sessions: Monday, Tuesday/);
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  fireEvent.click(submit());
  expect(persist).toHaveBeenCalledOnce();
});

it.each([
  ['the own seat', { owner: null, heroLabel: 'ann' }],
  ['a retry after the report was saved', { owner: 'ann', heroLabel: 'bo', receipt: { session: { id: 'game', label: 'Friday' } } }],
])('does not ask for %s', async (_, options) => {
  dialog(237, true, options);
  expect(await screen.findByLabelText(/All my hands/)).toBeChecked();
  expect(screen.queryByLabelText(/hole cards of/)).toBeNull();
  expect(submit()).toBeEnabled();
});

it.each([
  ['asks before other results are replaced', true, [{ net: 4700, name: 'Bob' }], true],
  ['adds missing results without asking', true, [], false],
  ['accepts the same results in another order', true, [{ net: 9700, name: 'Cat' }, { net: -10000, name: 'Bob' }], false],
  ['has nothing to replace on Free', false, [], false],
  ['goes by the plan in the answer, like the save', false, [{ net: 4700, name: 'Bob' }], true, 'pro'],
])('%s', async (_name, pro, opponents, asks, plan) => {
  dialog(237, pro, { plan, prior: { sessionId: 'game', label: 'Friday', net: 1000, opponents },
    ledger: { key: 'old', net: 1000, opponents: [{ name: 'Bob', net: -10000 }, { name: 'Cat', net: 9700 }] } });
  await screen.findByLabelText(/Statistics only/);
  // The user's own result is the same here, so the question has to say what else it replaces.
  expect(!!screen.queryByLabelText(/Update the existing bankroll entry.*also replaces the other players’ results/)).toBe(asks);
  expect(submit().disabled).toBe(asks);
});

it.each([
  ['208.2404166666667', 208.2404166666667, 1000, false],
  ['another net', 208.2404166666667, 900, true],
  ['another duration', 208.25, 1000, true],
  ['no duration', null, 1000, true],
])('compares a stored ledger with %s', async (_name, minutes, net, asks) => {
  dialog(237, true, { prior: { sessionId: 'game', label: 'Friday', net, minutes },
    ledger: { key: 'old', net: 1000, minutes: 208.24041666666668 } });
  await screen.findByLabelText(/Statistics only/);
  expect(!!screen.queryByLabelText(/Update the existing bankroll entry/)).toBe(asks);
  expect(submit().disabled).toBe(asks);
});

it.each([
  ['does not ask when the hands are in the linked session', [{ id: 'json-key', label: 'Friday' }], false],
  ['asks when the hands are in another session', [{ id: 'other', label: 'Monday' }], true],
  ['asks when the API does not name the sessions', undefined, true],
])('%s', async (_name, sessions, asks) => {
  dialog(237, true, { sessions, prior: { sessionId: 'json-key', label: 'Friday', net: 1000 } });
  await screen.findByLabelText(/Statistics only/);
  expect(!!screen.queryByLabelText(/Update the existing bankroll entry/)).toBe(asks);
  expect(submit().disabled).toBe(asks);
});

it('finds the saved session of a game with nothing but result-only hands', async () => {
  dialog(10000, true, { report: { hands: [], ranked: [] }, extras: [{ handId: 'bomb-1' }, { handId: 'bomb-2' }], heroLabel: 'Ann',
    sessions: [{ id: 'json-key', label: 'Home game' }], prior: { sessionId: 'json-key', label: 'Home game', net: 1000 } });
  await screen.findByLabelText(/Statistics only/);
  const check = fetch.mock.calls.find(([url]) => url === '/api/sessions');
  expect(JSON.parse(check[1].body)).toEqual({ op: 'check', handIds: ['bomb-1', 'bomb-2'] });
  expect(screen.getByLabelText('Session name')).toHaveValue('Home game');
  expect(screen.queryByLabelText(/Update the existing bankroll entry/)).toBeNull();
  expect(submit()).toBeEnabled();
  expect(screen.getByText(/Your report covers/)).toHaveTextContent('all 2 hands you played as Ann. 2 hands count toward the net result only');
});

it('says when an update changes the currency', async () => {
  dialog(237, true, { prior: { label: 'Euro night', unit: '€', net: 1000 }, ledger: { key: 'old', unit: '$', net: 1000 } });
  const consent = await screen.findByLabelText(/Update the existing bankroll entry for Euro night/);
  expect(consent.closest('label')).toHaveTextContent(/This changes it from Cash \(€\) to Cash \(\$\)\.$/);
  expect(consent.closest('label')).not.toHaveTextContent('other players');
  expect(submit()).toBeDisabled();
  fireEvent.click(consent);
  expect(submit()).toBeEnabled();
});

it.each([
  ['player name', { hero: 'Annie' }],
  ['table time', { minutes: 90, end: '2026-11-23T20:00:00Z' }],
  ['chips at the table', { stack: 11000, buyOut: 0 }],
  ['linked session', { sessionId: 'table-1' }],
  ['player name and the table time', { hero: 'Annie', minutes: 90 }],
])('names the %s if both results look the same', async (what, change) => {
  const ledger = { key: 'old', unit: '$', hero: 'Ann', buyIn: 10000, buyOut: 11000, stack: 0, net: 1000, minutes: 120 };
  dialog(237, true, { ledger, prior: { ...ledger, label: 'Friday', sessionId: 'game', ...change } });
  const consent = await screen.findByLabelText(/Update the existing bankroll entry/);
  expect(consent.closest('label')).toHaveTextContent('for Friday (buy-in $100.00, net +$10.00) with this ledger (buy-in $100.00, net +$10.00). This changes the ' + what + '.');
});

it('names both results when an entry would be replaced', async () => {
  dialog(237, true, { prior: { label: 'Friday', unit: '$', buyIn: 20000, stack: 45000, net: 25000 },
    ledger: { key: 'old', unit: '$', buyIn: 10000, stack: 0, net: -10000 } });
  expect(await screen.findByLabelText(/for Friday \(buy-in \$200\.00, net \+\$250\.00\) with this ledger \(buy-in \$100\.00, net −\$100\.00\)\./)).not.toBeChecked();
  expect(submit()).toBeDisabled();
});

it('suggests the name of the stored bankroll entry', async () => {
  const persist = dialog(237, true, { prior: { label: 'Euro night', net: 1000 }, ledger: { key: 'old', label: 'PokerNow', net: 1000 } });
  await screen.findByLabelText(/All my hands/);
  const name = screen.getByLabelText('Session name');
  expect(name).toHaveValue('Euro night');
  fireEvent.click(submit());
  fireEvent.change(name, { target: { value: 'June game' } });
  fireEvent.click(submit());
  expect(persist.mock.calls.map(([options]) => options.label)).toEqual(['Euro night', 'June game']);
});

it('suggests the date when the bankroll entry has the default name', async () => {
  dialog(237, true, { prior: { label: 'PokerNow', net: 1000 }, ledger: { key: 'old', label: 'PokerNow', net: 1000 } });
  await screen.findByLabelText(/All my hands/);
  expect(screen.getByLabelText('Session name').value).toContain('Nov 23');
});

it.each([
  ['Home game', 'Home game'], ['poker_now_log_pglABC123', 'Nov 23, 2026, 6:00 PM UTC'],
  ['Nov 23, 2026, 5:50 PM', 'Nov 23, 2026, 5:50 PM UTC'], // stored by a release that left out the zone
])('suggests the name an older import has in the library, but not a generated file name (%s)', async (label, expected) => {
  const persist = dialog(10000, true, { stored: [{ id: 'db-0', handId: hands[0].handId, label }] });
  await screen.findByLabelText(/All my hands/);
  expect(screen.getByLabelText('Session name')).toHaveValue(expected);
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].label).toBe(expected);
  fireEvent.change(screen.getByLabelText('Session name'), { target: { value: 'Mine' } });
  fireEvent.click(submit());
  expect(persist.mock.calls[1][0].label).toBe('Mine');
});

it('keeps flagged hands together with the key hands and says when some are left out', async () => {
  const flags = new Map([[hands[3].id, { 0: true }], [hands[4].id, { 0: false }], [ranking[0].id, { 0: true }]]);
  const persist = dialog(30, false, { flags });
  expect(await screen.findByLabelText(/Key hands · up to 5 \+ flagged/)).toBeChecked();
  expect(screen.queryByText(/won’t be saved/)).toBeNull();
  fireEvent.click(screen.getByLabelText(/Statistics only/));
  expect(screen.getByText('2 flagged hands won’t be saved.')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText(/Key hands/));
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection).toEqual([...ranking.slice(0, 5), hands[3]]);
});

it('counts a flagged key hand once after an opponent reset has copied the rows', async () => {
  const flags = new Map([[hands[3].id, { 0: true }], [ranking[0].id, { 0: true }]]);
  const persist = dialog(30, false, { flags, ranked: ranking.map(h => ({ ...h })) });
  expect(await screen.findByLabelText(/\+ flagged ?6/)).toBeChecked();
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection.map(h => h.id)).toEqual([...ranking.slice(0, 5), hands[3]].map(h => h.id));
});

it.each([[5, 1, []], [6, 3, [hands[3]]]])('fills the slots after the key hands with flagged ones, %i free', async (slots, n, kept) => {
  const persist = dialog(slots, false, { flags: new Map(hands.slice(3, 3 + n).map(h => [h.id, { 0: true }])) });
  expect(await screen.findByLabelText(/Key hands/)).toBeChecked();
  expect(screen.getByText(/flagged hands? won’t be saved/)).toHaveTextContent(n === 1 ? '1 flagged hand won’t' : '2 flagged hands won’t');
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection).toEqual([...ranking.slice(0, 5), ...kept]);
});

it('still preselects Statistics only when the key hands do not fit', async () => {
  dialog(3, false, { flags: new Map([[hands[3].id, { 0: true }]]) });
  expect(await screen.findByLabelText(/Statistics only/)).toBeChecked();
  expect(screen.getByLabelText(/Key hands/)).toBeDisabled();
  expect(screen.getByText('1 flagged hand won’t be saved.')).toBeInTheDocument();
});

it('offers the name of the saved report before that of the bankroll entry', async () => {
  const persist = dialog(10000, true, { sessions: [{ id: 'game', label: 'Friday game' }],
    prior: { sessionId: 'game', label: 'Euro night', net: 1000 }, ledger: { key: 'old', label: 'PokerNow', net: 1000 } });
  await screen.findByLabelText(/All my hands/);
  expect(screen.getByLabelText('Session name')).toHaveValue('Friday game');
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0]).toMatchObject({ label: 'Friday game', renamed: false, replaces: true });
});

it('offers the name of a saved report, not the file name of an older import that shares a hand', async () => {
  const label = 'poker_now_log_pglABC123', stored = [{ id: 'db-0', handId: hands[0].handId, label }];
  const older = { id: 'old', label, legacy: true, handIds: [hands[0].handId] };
  dialog(10000, true, { stored, sessions: [older, { id: 'game', label: 'Friday game', legacy: false, handIds: [hands[1].handId] }] });
  await screen.findByLabelText(/All my hands/);
  expect(screen.getByLabelText('Session name')).toHaveValue('Friday game');
  cleanup();
  dialog(10000, true, { stored, sessions: [older] });
  await screen.findByLabelText(/All my hands/);
  expect(screen.getByLabelText('Session name').value).toContain('Nov 23');
});

it('does not take a suggestion that ends in a space for a typed name', async () => {
  const persist = dialog(10000, true, { label: 'a'.repeat(99) + ' game.csv' });
  await screen.findByLabelText(/All my hands/);
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0]).toMatchObject({ label: 'a'.repeat(99), renamed: false });
});

it('marks a name as typed only when the user changed the suggestion', async () => {
  const persist = dialog(10000);
  const name = await screen.findByLabelText('Session name');
  await screen.findByLabelText(/All my hands/);
  const suggested = name.value;
  fireEvent.click(submit());
  fireEvent.change(name, { target: { value: 'Deep run' } });
  fireEvent.click(submit());
  expect(persist.mock.calls.map(([o]) => [o.label, o.renamed])).toEqual([[suggested, false], ['Deep run', true]]);
});

it.each([
  ['one saved session', { textHistory: true, sessions: saved.slice(0, 1) }],
  ['two sittings with one saved session each', { textHistory: true, sittings: sittings(5), sessions: saved }],
  ['a PokerNow log', { sessions: saved }],
  ['an older API', { textHistory: true }],
])('saves %s without another question', async (_, options) => {
  dialog(237, true, options);
  await screen.findByLabelText(/All my hands/);
  expect(screen.queryByLabelText(/Combine/)).toBeNull();
  expect(submit()).toBeEnabled();
});

// Two hands and a bomb pot. PokerNow marks whole chips, but names no currency.
function log(cents = true) {
  const deal = (n, events, fields) => ({ id: 'deal-' + n, number: n, gameType: 'th', dealerSeat: 0, smallBlind: 50, bigBlind: 100, cents, ...fields,
    players: ['ann', 'bo'].map((id, seat) => ({ id, seat, name: id, stack: 10000 })), events: events.map(payload => ({ payload })) });
  const fold = [{ type: 11, seat: 0 }, { type: 10, seat: 1, value: 100 }];
  return screenFile({ rawHands: [deal(1, fold), deal(2, fold), deal(3, [{ type: 1, seat: 0, value: 200 },
    { type: 7, seat: 1, value: 200 }, { type: 10, seat: 0, value: 400 }], { bombPot: true })] }, 'ann');
}
const euros = [{ id: 'june', label: 'June', handIds: ['deal-1'] }, { id: 'game', label: 'Euro night', currency: '€', handIds: ['deal-2'] }];

it('saves a log on its own in the currency of the saved session and says so', async () => {
  const persist = dialog(10000, true, { ...await log(), sessions: euros });
  expect(await screen.findByText(/its hands are saved in €, like the ones you already have/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Choose hands/ }));
  const picker = within(screen.getByRole('dialog', { name: 'Choose replays' }));
  expect(picker.getAllByText('€0.5/€1')).toHaveLength(2);
  fireEvent.click(picker.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(submit());
  const [{ currency, selection }] = persist.mock.calls[0];
  expect(currency).toBe('€');
  expect(selection.map(h => [h.unit, h.replay.setup.currency])).toEqual([['€', '€'], ['€', '€']]);
});

it.each([
  ['a log whose session is in dollars', {}, euros.slice(0, 1), '$'],
  ['a log of whole chips', { cents: false }, euros, 'chips'],
  ['a log with its ledger', { prior: { sessionId: 'game', label: 'Euro night', unit: '$', net: 1000 }, ledger: { key: 'old', unit: '$', net: 1000 } }, euros, '$'],
  ['a text history', { textHistory: true }, euros.slice(1), '$'],
  ['a log if the API does not name a currency', {}, undefined, '$'],
])('keeps the unit of %s', async (_, { cents, ...options }, sessions, unit) => {
  const persist = dialog(10000, true, { ...await log(cents), ...options, sessions });
  await screen.findByLabelText(/All my hands/);
  expect(screen.queryByText(/names no currency/)).toBeNull();
  fireEvent.click(submit());
  expect(persist.mock.calls[0][0].selection.map(h => h.unit)).toEqual([unit, unit]);
});

it('finds the session of a game by its ID, because another part of the game can share no hand', async () => {
  dialog(10000, true, { gameId: 'pgl1' });
  await screen.findByLabelText(/All my hands/);
  const [, check] = fetch.mock.calls.find(([url]) => url === '/api/sessions');
  expect(JSON.parse(check.body)).toMatchObject({ op: 'check', id: 'game' });
});

it.each(['', null, 0])('sends no game ID when the file has %j', async gameId => {
  dialog(10000, true, { gameId });
  await screen.findByLabelText(/All my hands/);
  const [, check] = fetch.mock.calls.find(([url]) => url === '/api/sessions');
  expect(JSON.parse(check.body)).not.toHaveProperty('id');
});

it('says when a library check that hit the save limit continues', async () => {
  dialog(10000, true, { limited: 40 });
  expect(await screen.findByText('Continues automatically in 40s.')).toBeVisible();
  expect(submit()).toBeDisabled();
});

it('says when saving the statistics of an observed table continues', () => {
  render(<SavePlayers temporary={{ scan: { table: hands, people: [{ group: 1 }] }, sync: { done: 0, resumeAt: Date.now() + 30000 } }}/>);
  expect(screen.getByText('Saving resumes automatically in 30s.')).toBeVisible();
});

it('describes a session of one hand in the singular', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ existing: [] }) })));
  const scan = { gameKey: 'game', table: [{}], report: { hands: hands.slice(0, 1), ranked: [] } };
  render(<SessionSave pro onClose={() => {}} temporary={{ remaining: 1, scan, persist: vi.fn(),
    session: { label: 'game', at: '2026-11-23T18:00:00Z' }, stored: new Map(), flags: new Map() }}/>);
  expect(await screen.findByText(/1 slot available/)).toBeInTheDocument();
  expect(screen.getByText(/Your report covers/)).toHaveTextContent('Your report covers the one hand you played as Ann. Player stats cover 1 deal at the table.');
});
