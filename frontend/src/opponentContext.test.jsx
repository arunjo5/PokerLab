import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { filterHistory, HistoryFilters } from './HistoryFilters.jsx';
import { PlayerManager } from './PlayerManager.jsx';
import { OpponentProfiles } from './OpponentProfiles.jsx';
import { observationFor, opponentProfiles, profileDraft, readConfidence, scopeProfile, studyIdea } from './opponentProfiles.js';
import { exampleReplay } from './playgroundExample.js';
import { riverActions } from './sessionStats.js';
import { resetImportedOpponents } from './playerDirectory.js';
import { opponentSamples, selectedRead } from './opponentReads.js';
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
      expect(observationFor(sample[0],'s')).toBeNull();
      expect(sample[0].replay.actions).toBe(table[0].replay.actions);
    }
    expect(next.scan.people.map(r => r.ref)).toEqual(refs.slice(1));
    expect(next.scan.sameHand).toEqual([refs.slice(1)]);
    const cleared = resetImportedOpponents(next,null,{profiles:[directory[1]]});
    expect(opponentProfiles(cleared.scan.report.hands,{directory})).toEqual([]);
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
    act(() => { result.current.start({...scan,observe:false,report:{hands:table}}); });
    expect(result.current.temporary.session.id).not.toBe(ids[0]);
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
function manager(profiles = directory) {
  const refresh = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ok:true,json:async () => ({profiles})})));
  render(<PlayerManager directory={{profiles}} pro refresh={refresh}/>);
  fireEvent.click(screen.getByText('Manage players'));
  return refresh;
}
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
  it.each([['Reset statistics','resetStats'],['Delete opponent','deleteOpponent']])('confirms %s for the selected opponent', async (action,op) => {
    const refresh = manager();
    fireEvent.click(screen.getByRole('button',{name:action}));
    const modal = screen.getByRole('dialog',{name:/James/});
    expect(within(modal).getByText(/bankroll/)).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button',{name:'Cancel'}));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:action}));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:action}));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({op,profileId:'James'});
    expect(screen.queryByRole('dialog')).toBeNull();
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
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({op:'resetAll',confirmation:'RESET'});
  });
  it('never offers a reset or delete on your own profile', () => {
    manager([directory[1]]);
    expect(screen.queryByRole('button',{name:/Reset|Delete/})).toBeNull();
  });
});
