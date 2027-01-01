import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { filterHistory, HistoryFilters } from './HistoryFilters.jsx';
import { PlayerManager, usePlayers } from './PlayerManager.jsx';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { observationFor, opponentProfiles, profileDraft, readConfidence, scopeProfile, studyIdea } from './opponentProfiles.js';
import { exampleReplay } from './playgroundExample.js';
import { riverActions } from './sessionStats.js';
import { resetImportedOpponents } from './playerDirectory.js';
import { loadOpponentReads, opponentSamples, selectedRead } from './opponentReads.js';
import { Practice } from './TrainingSetup.jsx';
import { useSessionImport } from './useSessionImport.js';
import { SessionsLibrary } from './SessionsLibrary.jsx';

const refs = ['a','b','c'].map(c => c.repeat(64));
const directory = ['James','Me','Tom'].map((name,i) => ({
  id:name, name, isSelf:i === 1, tracked:i !== 1, refs:[{ref:refs[i],aliases:[name]}],
}));
function row(key, count = 2, multiway = false) {
  const replay = structuredClone(exampleReplay);
  replay.refs = refs.slice(0,count);
  replay.observationKey = key.repeat(64);
  if (count === 3) {
    replay.setup.seats[1].pos = 'SB';
    replay.setup.seats.push({name:'Tom',pos:'BB',stack:180});
    replay.actions = [
      {seat:0,type:'raise',amount:6}, {seat:1,type:'call'}, {seat:2,type:multiway ? 'call' : 'fold'},
      ...[1,2].flatMap(street => (multiway ? [1,2,0] : [1,0]).map(seat => ({street,seat,type:'check'}))),
      {street:3,seat:1,type:'bet',amount:6}, ...(multiway ? [{street:3,seat:2,type:'fold'}] : []),
      {street:3,seat:0,type:'call'},
    ];
  }
  return { id:key, name:'Hand #' + key, replay };
}
function choose(name, label) {
  fireEvent.click(screen.getByRole('combobox',{name}));
  fireEvent.click(screen.getByRole('option',{ name:label }));
}

describe('starting size, street populations and river models', () => {
  it.each([2,3,4,5,6,7,8,9,10])('matches %i active players in statistics, compact observations and saved hands', n => {
    const seats = Array.from({length:n},() => ({stack:5}));
    const matched = [{stats:{players:n}},{seats},{replay:{setup:{seats:[...seats,{sittingOut:true},{stack:0}]}}}];
    const rows = [...matched,{ stats:{players:11} },{ format:'short-handed' }];
    expect(filterHistory(rows,{format:n === 2 ? 'heads-up' : String(n)})).toEqual(matched);
  });
  it('matches calculator hands by the players entered', () => {
    const spots = [2,3,7].map(playerCount => ({playerCount}));
    const replay = {setup:{seats:[{stack:5},{stack:5},{stack:5},{sittingOut:true}]}};
    const rows = [...spots,{playerCount:4,replay}];
    const found = format => filterHistory(rows,{format}).map(r => rows.indexOf(r));
    expect(['heads-up','short-handed','full-ring','3','4'].map(found)).toEqual([[0],[1,3],[2],[1,3],[]]);
  });
  it('keeps the full format groups and offers exact starting counts', () => {
    const change = vi.fn();
    render(<HistoryFilters change={change}/>);
    choose('Table format','6 players');
    expect(change).toHaveBeenCalledWith({format:'6'});
    expect(filterHistory([{stats:{players:3}},{stats:{players:6}},{stats:{players:7}}],{format:'short-handed'})).toHaveLength(2);
  });
  it('keeps three-handed pots in their starting format and records river players before a fold', () => {
    const rows = [row('a'),row('b',3),row('c',3,true)];
    const archive = rows.map(r => observationFor(r,'s1'));
    for (const source of [rows,[]]) {
      const [james] = opponentProfiles(source,{directory,archive});
      expect(james.history.map(h => [h.players,h.streets[3].players])).toEqual([[2,2],[3,2],[3,3]]);
      const three = scopeProfile(james,{players:'3'});
      expect(three.hands).toBe(2);
      const headsUp = scopeProfile(three,{pot:'heads-up'});
      const draft = profileDraft(headsUp,true);
      expect(draft.exploit.source).toMatchObject({ context:'3-handed · Heads-up rivers · Against your bets',
        obs:{ hands:1, faced:1, call:1, betOpp:0 } });
      expect(headsUp.history[0].id).toBe(source.length ? 'b' : 'b'.repeat(64));
      const multiway = scopeProfile(three,{pot:'multiway'});
      expect(multiway.hands).toBe(1);
      expect(multiway.river).toBeNull();
      expect(profileDraft(scopeProfile(three,{ position:'BB' }))).toBeNull();
    }
  });
  it('keeps archived responses to my bets after my player identity is forgotten', () => {
    const archive = [observationFor(row('b',3),'s1')];
    archive[0].seats[1] = { ref:null, stats:[], self:true };
    const players = opponentProfiles([],{directory:directory.filter(p => !p.isSelf),archive});
    expect(players.map(p => p.name)).toEqual(['James','Tom']);
    expect(players[0].history[0]).toMatchObject({shared:true,players:3});
    expect(profileDraft(players[0],true).exploit.source.obs).toMatchObject({faced:1,call:1});
  });
  it('reads old compact hands without guessing how many players stayed in a multi-player pot', () => {
    const archive = [row('a'),row('b',3)].map(r => observationFor(r,'s1'));
    for (const h of archive) for (const seat of h.seats) seat.stats = [1,...seat.stats.slice(1,19)];
    const [james] = opponentProfiles([],{directory,archive});
    expect(james.hands).toBe(2);
    expect(scopeProfile(james,{pot:'heads-up'}).hands).toBe(1);
    expect(scopeProfile(james,{pot:'multiway'}).hands).toBe(0);
    expect(profileDraft(james).exploit.source.obs.faced).toBe(2);
  });
  it('selects recent dated hands in play order and never leaks the full sample into a filtered recommendation', () => {
    const rows = Array.from({ length:15 }, (_,i) => ({
      ...row(i.toString(16)),playedAt: i === 14 ? null : new Date(Date.UTC(2024,1,i+1)).toISOString(),
    }));
    const [james] = opponentProfiles(rows,{directory});
    expect(studyIdea(james).filter).toBe('response');
    const recent = scopeProfile(james,{ position:'BTN',recent:'3' });
    expect(recent.history.map(h => h.id)).toEqual(['d','c','b']);
    expect(studyIdea(recent).filter).toBe('all');
    expect(profileDraft(recent).exploit.source.obs).toMatchObject({hands:3,call:3,faced:3});
    expect([11,12,49,50].map(readConfidence)).toEqual(['Low','Moderate','Moderate','Higher']);
  });
  it('carries the displayed sample into the solver and disables incompatible combinations', () => {
    const onSolver = vi.fn();
    render(<OpponentProfiles rows={[row('a'),row('b',3),row('c',3,true)]} directory={directory} onSolver={onSolver}/>);
    choose('Starting players',/3-handed/);
    choose('Players on river','Heads-up');
    fireEvent.click(screen.getByLabelText(/Only responses to my river bets/));
    fireEvent.click(screen.getByRole('button',{name:'Open exploit solver'}));
    expect(onSolver.mock.calls[0][0].exploit.source).toMatchObject({
      context:'3-handed · Heads-up rivers · Against your bets',obs:{hands:1,call:1,faced:1},
    });
    choose('Starting players',/Heads-up/);
    choose('Players on river','Multiway');
    expect(screen.getByRole('button',{name:'Open exploit solver'})).toBeDisabled();
  });
  it('keeps reset statistics out of saved replays, archive overlaps and backfilled reads', () => {
    const old = row('a',3);
    const archive = [observationFor(old,'s1')];
    archive[0].seats[0] = {ref:null,stats:[]};
    expect(opponentProfiles([old],{directory,archive}).map(p => p.name)).toEqual(['Tom']);
    old.replay.hiddenOpponents = [0];
    expect(opponentProfiles([old],{directory}).map(p => p.name)).toEqual(['Tom']);
    expect(riverActions(old.replay,1)).not.toHaveProperty('Reed');
    expect(opponentProfiles([old,row('b')],{directory}).find(p => p.name === 'James').hands).toBe(1);
  });
  it('updates the evidence when a second selection has the same number of hands', () => {
    const sample = prefix => Array.from({length:12},(_,i) => row(prefix + i));
    const {rerender} = render(<OpponentProfiles rows={sample('a')} directory={directory}/>);
    fireEvent.click(screen.getByRole('button',{name:'Review hands'}));
    expect(screen.getByText('Hand #a0')).toBeVisible();
    rerender(<OpponentProfiles rows={sample('b')} directory={directory}/>);
    expect(screen.queryByText('Hand #a0')).toBeNull();
    expect(screen.getByText('Hand #b0')).toBeVisible();
  });
  it('lists supporting hands newest first, across replays and stored observations', () => {
    const at = (key, day) => ({ ...row(key), playedAt: day && '2026-10-' + day + 'T20:00:00.000Z' });
    const saved = [at('a', '03'), at('b', null), at('c', '09')];
    const archive = ['d', 'e', 'f'].map((key, i) => observationFor(at(key, ['01', '10', '05'][i]), 's1'));
    render(<OpponentProfiles rows={saved} archive={archive} directory={directory}/>);
    const evidence = within(screen.getByRole('region', { name: 'Supporting hands' }));
    const dates = () => evidence.getAllByText(/^2026-10-/).map(el => el.textContent.slice(8, 10));
    expect(dates()).toEqual(['10', '09', '05', '03', '01']);
    fireEvent.click(evidence.getByRole('button', { name: 'Next page' }));
    expect(evidence.getByText('Hand #b')).toBeVisible();
  });
  it('masks the current review and failed save attempts without changing the personal sample', () => {
    const table = [row('a',3)];
    const scan = { table, rows:table, sameHand:[refs], people:directory.map((p,i) => ({isSelf:p.isSelf,ref:refs[i]})),
      report:{ hands:table, ranked:table } };
    const current = { scan, saveIssue:{options:{selection:table}}, failure:{failed:table} };
    const next = resetImportedOpponents(current,new Set([refs[0]]),{profiles:directory});
    for (const sample of [next.scan.rows,next.scan.table,next.scan.report.hands,next.scan.report.ranked,
      next.failure.failed,next.saveIssue.options.selection]) {
      expect(sample[0].replay).toBe(next.scan.rows[0].replay);
      expect(opponentProfiles(sample,{directory}).map(p => p.name)).toEqual(['Tom']);
      const { seats } = observationFor(sample[0],'s');
      expect(seats).toEqual([{ref:null,stats:[]},...observationFor(table[0],'s').seats.slice(1)]);
      expect(sample[0].replay.actions).toBe(table[0].replay.actions);
    }
    expect(next.scan.people.map(r => r.ref)).toEqual(refs.slice(1));
    expect(next.scan.sameHand).toEqual([refs.slice(1)]);
    const cleared = resetImportedOpponents(next,null,{profiles:[directory[1]]});
    expect(opponentProfiles(cleared.scan.report.hands,{directory})).toEqual([]);
    expect(observationFor(cleared.scan.table[0],'s')).toBeNull();
    expect(table[0].replay.hiddenOpponents).toBeUndefined();
  });
  it('assigns one durable Library ID to repeat observer imports, independent of the personal session', async () => {
    const table = [row('a')], ids = [];
    const scan = { rows:table, table, people:directory, observe:true };
    vi.stubGlobal('fetch',vi.fn(async (url,options) => {
      if (url === '/api/observations') ids.push(JSON.parse(options.body).hands[0].sessionId);
      return {ok:true,json:async () => ({profiles:directory,added:1,duplicates:0})};
    }));
    const {result} = renderHook(() => useSessionImport({saveCap:10000,saved:0},vi.fn()));
    for (let i = 0; i < 2; i++) {
      act(() => { result.current.start(scan); });
      await act(async () => { await result.current.temporary.savePlayers(); });
      expect(result.current.temporary.session.id).toBe(ids[i]);
    }
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).toBe('table-' + table[0].replay.observationKey);
    // All hands without a known owner has no personal report either.
    for (const report of [null,{hands:[]}]) {
      act(() => { result.current.start({...scan,observe:false,report}); });
      expect(result.current.temporary.session.id).toBe(ids[0]);
    }
    // Bomb pots alone make a report, too.
    for (const own of [{report:{hands:table}},{report:{hands:[]},extras:[{handId:'bomb-1'}]}]) {
      act(() => { result.current.start({...scan,observe:false,...own}); });
      expect(result.current.temporary.session.id).not.toBe(ids[0]);
    }
  });
  it('never inflates size-specific samples with an overlapping replay or a report-only result', () => {
    const archive = [observationFor(row('a'),'s'),observationFor(row('b',3),'s')];
    const stats = { players:3,opp:{James:[1,0,0,1,1,0,0]} };
    const [james] = opponentSamples([{stats,observationKey:'b'.repeat(64)},{stats,observationKey:'other'},
      {stats:{players:3},archived:true}],directory,archive);
    expect(selectedRead(james)).toMatchObject({hands:3,faced:3,fold:1});
    expect(selectedRead(james)).not.toHaveProperty('tables');
    expect(selectedRead(james,'3')).toMatchObject({hands:2,faced:2,fold:1});
    expect(selectedRead(james,'2')).toMatchObject({hands:1,call:1,fold:0});
    expect(selectedRead(james,'5')).toBeNull();
  });
  it('reports a failed profile lookup instead of returning only the saved replays', async () => {
    const hands = [{ id:'h1', observationKey:refs[2], stats:{ players:2, opp:{James:[1,1,0,0,0,0,0]} } }];
    const reply = status => vi.fn(async url => url.startsWith('/api/players') ?
      { ok:false, status, json:async () => ({ error:'Try again.' }) } :
      { ok:true, json:async () => url.startsWith('/api/sessions') ? { items:[] } : { hands } });
    vi.stubGlobal('fetch', reply(500));
    await expect(loadOpponentReads('reads-500')).rejects.toThrow('Try again.');
    vi.stubGlobal('fetch', reply(404));
    expect(await loadOpponentReads('reads-404')).toMatchObject([{ name:'James', hands:1 }]);
  });
  it('tells opponents of the same name apart by the code in Manage players', () => {
    const old = row('a');
    delete old.replay.refs;
    old.replay.setup.seats[0].name = 'James';
    const profiles = directory.map((p,i) => ({ ...p, id:'profile-' + i }));
    render(<OpponentProfiles rows={[old,row('b')]} directory={profiles} sessionOnly/>);
    const table = within(screen.getByRole('table',{name:'Opponents this session'}));
    expect(table.getAllByRole('button').map(b => b.textContent)).toEqual(['James · unlinked','James · …aaaaaa']);
  });
  it('enforces the training opportunity minimum after narrowing by starting size', async () => {
    const hands = [2,6].map(players => ({stats:{players,opp:{James:players === 2 ? [25,0,0,25,25,0,0] : [15,0,0,15,0,15,0]}}}));
    vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles:[],hands})})));
    render(<Practice mode="exploit" account="context-trainer" pro/>);
    choose('Opponent','From saved hands');
    await screen.findByRole('combobox',{name:'Saved opponent'});
    choose('Saved opponent',/James/);
    const start = screen.getByRole('button',{name:'Start training'});
    expect(start).toBeEnabled();
    choose('Starting table size',/6-handed/);
    expect(start).toBeDisabled();
    expect(screen.getByText(/15 of 20 required/)).toBeInTheDocument();
    choose('Starting table size',/Heads-up game/);
    expect(start).toBeEnabled();
    expect(screen.getByText(/25 bets faced/)).toBeInTheDocument();
  });
});

afterEach(() => vi.unstubAllGlobals());
it('lists the playing date of a saved session once', async () => {
  const at = '2026-07-19T01:25:00Z';
  const sessions = ['friday','Jul 19, 2026, 1:25 AM'].map((label,i) => ({id:label,label,at,playedAt:at,hands:i ? 1 : 12,replays:3,complete:true}));
  vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({sessions})})));
  render(<SessionsLibrary/>);
  expect(await screen.findByText('2026-07-19 UTC · 12 hands · 3 replays')).toBeVisible();
  expect(screen.getByText('Jul 19, 2026, 1:25 AM UTC')).toBeVisible();
  expect(screen.getByText('1 hand · 3 replays')).toBeVisible();
});
function manager(profiles = directory) {
  const refresh = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ok:true,json:async () => ({profiles})})));
  render(<PlayerManager directory={{profiles}} pro refresh={refresh}/>);
  fireEvent.click(screen.getByText('Manage players'));
  return refresh;
}
it('counts tracked opponents on Free only when there are profiles to track', () => {
  const show = profiles => render(<PlayerManager directory={{profiles}} hasHistory refresh={vi.fn()}/>);
  const { unmount } = show([]);
  expect(screen.queryByText(/of 3 opponents on Free/)).toBeNull();
  unmount();
  show(directory);
  expect(screen.getByText('Tracking 2 of 3 opponents on Free.')).toBeInTheDocument();
});
describe('opponent deletion safeguards', () => {
  it.each([[0,'No table observations are saved for this session.'],[397,'Saved table observations stay.']])(
    'warns before removing replay-only stats with %i saved observations and makes no background writes', async (observations,copy) => {
      const session = { id:'session', name:'Friday', label:'Friday', hands:237, replays:237, observations, favorites:1, complete:true };
      vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({sessions:[session]})})));
      render(<SessionsLibrary/>);
      fireEvent.click(await screen.findByLabelText('Archive replays for Friday'));
      const modal = within(screen.getByRole('dialog'));
      expect(modal.getByText(copy)).toBeVisible();
      expect(modal.getByText(/Opponent stats based only on these replays will be lost/)).toBeVisible();
      expect(modal.getByRole('button',{name:'Archive 236 replays'})).toBeEnabled();
      fireEvent.click(modal.getByRole('button',{name:'Cancel'}));
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch.mock.calls[0][0]).toBe('/api/sessions?list=1');
    },
  );
  it.each([[1,/1 replay kept\. Your report has no result for it\.$/],[2,/2 replays kept\. Your report has no result for them\.$/],[undefined,/^Replays archived\.$/]])(
    'says how many replays an archive kept (%s)', async (kept,copy) => {
      const session = { id:'session', label:'Friday', hands:6, replays:8, observations:8, favorites:0, complete:true };
      vi.stubGlobal('fetch',vi.fn(async (_url,options) => ({ok:true,json:async () => options?.body ? {success:true,kept} : {sessions:[session]}})));
      render(<SessionsLibrary onChange={() => {}}/>);
      fireEvent.click(await screen.findByLabelText('Archive replays for Friday'));
      fireEvent.click(screen.getByRole('button',{name:'Archive 8 replays'}));
      expect(await screen.findByText(copy)).toBeVisible();
    },
  );
  it.each([['Reset statistics','resetStats'],['Delete opponent','deleteOpponent']])('confirms %s for the selected opponent', async (action,op) => {
    const refresh = manager();
    fireEvent.click(screen.getByRole('button',{name:action}));
    const modal = screen.getByRole('dialog',{name:/James/});
    expect(within(modal).getByText(/bankroll, saved replays and saved solves/)).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button',{name:'Cancel'}));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:action}));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:action}));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({op,profileId:'James',refs:[refs[0]]});
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it.each([
    ['Reset statistics',409,'This profile changed. Refresh and check its linked IDs.'],
    ['Delete opponent',409,'This profile changed. Refresh and check its linked IDs.'],
    ['Delete opponent',404,'Choose an opponent to update.'],
  ])('closes the dialog of %s when the profile changed elsewhere (%i)', async (action,status,error) => {
    vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles:directory})})));
    fetch.mockResolvedValueOnce({ok:false,status,json:async () => ({error})});
    const refresh = vi.fn();
    const page = profiles => <PlayerManager directory={{profiles}} pro refresh={refresh}/>;
    const { rerender } = render(page(directory));
    fireEvent.click(screen.getByText('Manage players'));
    const button = screen.getByRole('button',{name:action});
    const confirm = () => {
      button.focus();
      fireEvent.click(button);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:action}));
    };
    confirm();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent(error);
    expect(button).toHaveFocus();
    expect(refresh).toHaveBeenCalledOnce();
    const linked = [refs[0],'d'.repeat(64)];
    rerender(page([{...directory[0],refs:linked.map(ref => ({ref,aliases:[]}))},...directory.slice(1)]));
    confirm();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({profileId:'James',refs:linked});
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('requires RESET exactly, keeps errors in the dialog and allows retry', async () => {
    const refresh = manager();
    fetch.mockResolvedValueOnce({ok:false,json:async () => ({error:'Save failed'})});
    fireEvent.click(screen.getByRole('button',{name:'Reset all opponents'}));
    const modal = within(screen.getByRole('dialog'));
    const button = modal.getByRole('button',{name:'Reset all opponents'});
    expect(button).toBeDisabled();
    fireEvent.change(modal.getByRole('textbox'),{target:{value:'reset'}});
    expect(button).toBeDisabled();
    fireEvent.change(modal.getByRole('textbox'),{target:{value:'RESET'}});
    fireEvent.click(button);
    expect(await modal.findByRole('alert')).toHaveTextContent('Save failed');
    expect(refresh).toHaveBeenCalledOnce();
    fireEvent.click(button);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({op:'resetAll',confirmation:'RESET'});
  });
  it('drops invisible marks from a pasted display name', async () => {
    manager();
    const name = screen.getByLabelText('Display name');
    fireEvent.change(name,{target:{value:'\u2068\u2069'}});
    expect(screen.getByRole('button',{name:'Rename'})).toBeDisabled();
    fireEvent.change(name,{target:{value:'\u2068Dan\u2069'}});
    fireEvent.click(screen.getByRole('button',{name:'Rename'}));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({op:'rename',profileId:'James',name:'Dan'});
  });
  it('reads the players again after a change whose answer was lost, also when the page was left', async () => {
    const refresh = manager();
    fetch.mockImplementation((_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    fireEvent.change(screen.getByLabelText('Display name'),{target:{value:'Jim'}});
    fireEvent.click(screen.getByRole('button',{name:'Rename'}));
    expect(refresh).not.toHaveBeenCalled();
    cleanup();
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });
  it('keeps the players on screen when reading them again fails', async () => {
    vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles:directory,hands:[]})})));
    const cache = {};
    const { result } = renderHook(() => usePlayers('u1',true,true,cache));
    await waitFor(() => expect(result.current.directory).toBeDefined());
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    act(() => { result.current.retry(); });
    await waitFor(() => expect(result.current.error).toBe('Network error'));
    expect(result.current.directory.profiles).toEqual(directory);
    expect(cache.current).toBeNull();
  });
  it('keeps the focus in the name field after a rename', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ok:true,json:async () => ({profiles:directory})})));
    const people = name => [{ ...directory[0], name }, ...directory.slice(1)];
    const refresh = vi.fn();
    const { rerender } = render(<PlayerManager directory={{profiles:people('James')}} pro refresh={refresh}/>);
    fireEvent.click(screen.getByText('Manage players'));
    const field = () => screen.getByLabelText('Display name');
    fireEvent.change(field(), { target:{ value:'Jim' } });
    screen.getByRole('button',{name:'Rename'}).focus();
    fireEvent.click(screen.getByRole('button',{name:'Rename'}));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    rerender(<PlayerManager directory={{profiles:people('Jim')}} pro refresh={refresh}/>);
    expect(field()).toHaveValue('Jim');
    expect(field()).toHaveFocus();
  });
  it('never offers a reset or delete on your own profile', () => {
    manager([directory[1]]);
    expect(screen.queryByRole('button',{name:/Reset|Delete/})).toBeNull();
  });
  it('lets you separate your only ID when it is someone else’s seat', async () => {
    const refresh = manager([directory[1]]);
    fireEvent.click(screen.getByRole('button',{name:'Move to separate profile'}));
    expect(screen.getByRole('group',{name:'Confirm profile change'})).toHaveTextContent('Sessions and ledgers saved with this ID count as yours until you delete them. You’ll choose your player again');
    fireEvent.click(screen.getByRole('button',{name:'Confirm'}));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({op:'unlink',profileId:'Me',ref:refs[1]});
  });
});
