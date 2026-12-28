import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignments, groupPlayers, identifyPlayers, loadObservations, markHands, OBSERVE,
  prepareDirectory, privateKey, suggestion } from './playerDirectory.js';
import { screenFile } from './sessionScreen.js';
import { rosterFromHands } from './pokernowImport.js';
import { parseLedger, linkedLedger, ledgerSummary, matchLedger } from './ledgerImport.js';
import { handDate, inPeriod, periodBounds, playedTime, timestamp } from './historyDates.js';
import { filterHistory } from './HistoryFilters.jsx';
import { observationFor, opponentProfiles, profileDraft, profileTrends } from './opponentProfiles.js';
import { historyHero } from './handFormat.js';
import { analyzeHand } from './sessionStats.js';
import { riverReads } from './opponentReads.js';
import { exampleReplay } from './playgroundExample.js';
import { observationInputs } from '../../backend/src/lib/players.ts';

const signal = () => new AbortController().signal;
const ok = data => ({ ok: true, json: async () => data });
const actor = (id, name = id, seat = 0) => ({ id, name, seat, stack: 100 });
const hand = (number, p = actor('id-a','A'), q = actor('id-b','B')) => ({
  id: 'h' + number, number, gameType: 'th', dealerSeat: 0, smallBlind: 1, bigBlind: 2,
  players: [{ ...p, hand: ['As','Ah'] }, { ...q, seat:1 }],
  events: [{payload:{type:11,seat:0}}, {payload:{type:10,seat:1,value:2}}],
});
const file = rawHands => ({ rawHands, players: rosterFromHands(rawHands) });
const ledgerRows = 'id,name,start,end,buyIn,buyOut\n' +
  'id-a,A,2026-01-01 10:00,2026-01-01 10:40,1200,1400\n' +
  'id-c,C,2026-01-01 11:10,2026-01-01 11:30,1500,1400\n' +
  'id-b,B,2026-01-01 09:00,2026-01-01 12:00,1500,1400';
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async () => ok({ profiles: [] })));
});
afterEach(() => vi.unstubAllGlobals());

describe('Matching table participants', () => {
  it('never labels an opponent reveal as the owner on a missing, hidden or unassigned seat', () => {
    const setup = {seats:[{name:'Opp',cards:['Ah','As']},{name:'Owner',cards:null}]};
    expect(historyHero({setup,hero:1})).toBe(1);
    expect(historyHero({setup,heroAbsent:true})).toBe(-1);
    expect(historyHero({setup,hero:null})).toBe(-1);
    expect(historyHero({setup,roster:[0,1]})).toBe(-1);
    expect(historyHero({setup})).toBe(0);
  });
  it('recognizes IDs within one account, treats nicknames as hints and excludes co-seated or ambiguous guests', async () => {
    const ref = await privateKey('me','player','id-a');
    expect(ref).not.toEqual(await privateKey('another','player','id-a'));
    const james = { id:'p1', name:'James', refs:[{ref, aliases:['JJ88']}] };
    vi.stubGlobal('fetch', vi.fn(async () => ok({ profiles: [james] })));
    const log = file([hand(1,actor('id-a','New nickname'),actor('id-b','James')),
      hand(2,actor('id-c','James32')), hand(3,actor('id-c','Jim'))]);
    const d = await prepareDirectory(log, null, 'me', signal());
    const c = d.people.get('id-c');
    expect(c.aliases).toEqual(['James32','Jim']);
    expect(c.maybe).toEqual(james);
    expect(d.people.get('id-b').maybe).toBeNull();
    expect(suggestion(c,[james,{...james,id:'p2'}])).toBeNull();
    expect(assignments(d).get('id-a').name).toBe('James');
    expect(assignments(d).get('id-c').profileId).toBeUndefined();
    expect(assignments(d,{ [c.ref]:{target:'p1'} }).get('id-c').name).toBe('James');
    expect(() => assignments(d,{ [d.people.get('id-b').ref]:{target:'p1'} })).toThrow(/shared a hand/);
    expect(JSON.stringify(fetch.mock.calls)).not.toMatch(/New nickname|James32|id-c/);
  });
  it('tracks active intervals under two IDs, skipping breaks, overlap and hands played by others', async () => {
    const log = file([hand(1),hand(2,actor('d','D')),hand(3,actor('id-c','C')),hand(3,actor('id-c','C'))]);
    const ledger = parseLedger(ledgerRows);
    const d = await prepareDirectory(log, ledger, 'me', signal());
    const members = assignments(d, { [d.people.get('id-a').ref]: {name:'Alex'}, [d.people.get('id-c').ref]: {peer:'id-a'} });
    expect(groupPlayers(log.players,members).find(p => p.name === 'Alex').ids.sort()).toEqual(['id-a','id-c']);
    const linked = linkedLedger(ledger,members);
    const player = matchLedger(log,linked).matches.find(p => p.name === 'Alex');
    const summary = await ledgerSummary(linked,player,'$',1);
    expect(summary).toMatchObject({ hero:'Alex', minutes:60, net:100, start:'2026-01-01T10:00:00.000Z' });
    expect(JSON.stringify(summary)).not.toMatch(/id-a|id-c|stints/);
    expect(() => linkedLedger(parseLedger(ledgerRows.replace('11:10','10:30')),members)).toThrow(/overlapping/);
    const scan = await screenFile(log,'id-c',{identity:{members, fallback:summary.start}});
    await markHands(scan.table,'me',signal());
    expect(scan.report.hands.map(r => r.number)).toEqual([1,3]);
    expect(scan.rows[0].summary.players[0]).toBe('Alex');
    expect(scan.rows[0].replay.playedAt).toBe(summary.start);
    expect(scan.report.absent).toBe(1);
    expect(scan.duplicates).toBe(1);
    expect(scan.table).toHaveLength(3);
    const players = identifyPlayers(members,'id-c');
    expect(players.filter(p => p.isSelf)).toHaveLength(2);
    expect(JSON.stringify(players)).not.toMatch(/id-a|id-c/);
    const directory = players.map(p => ({id:p.group, name:p.name, refs:[p], isSelf:p.isSelf}));
    const profiles = opponentProfiles(scan.table,{wholeTable:true,directory});
    expect(profiles.map(p => [p.name,p.hands])).toEqual([['B',3],['D',1]]);
    const observer = await screenFile(log,OBSERVE,{ identity:{members,observe:true} });
    expect(observer.report).toBeNull();
    expect(observer.table.every(r => r.replay.hero == null)).toBe(true);
    expect(identifyPlayers(members,OBSERVE,true).some(p => p.isSelf)).toBe(false);
    expect(opponentProfiles(observer.table,{wholeTable:true}).reduce((n,p) => n+p.hands,0)).toBe(6);
  });
  it('does not create a persistent identity for an absent ID or reuse a display name as a site ID', async () => {
    const log = file([hand(1,actor(null,'Missing'))]);
    const members = assignments(await prepareDirectory(log,null,'me',signal()));
    expect(members.size).toBe(1);
    const {table} = await screenFile(log,OBSERVE,{identity:{members,observe:true}});
    await markHands(table,'me',signal());
    expect(observationFor(table[0],'session')).toBeNull();
  });
});

describe('Compact observations and historical recalculation', () => {
  const person = (name, refs, isSelf = false) => ({ name, id:name, refs:refs.map(ref => ({ref, aliases:[name]})),isSelf });
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64), d = 'd'.repeat(64);
  const original = { id:'old', replay:{...exampleReplay, refs:[a,b], observationKey:a, playedAt:'2025-01-01T00:00:00.000Z'} };
  const guest = { id:'new', replay:{...exampleReplay, refs:[c,d], observationKey:b, hero:null, playedAt:'2026-01-01T00:00:00.000Z'} };
  it('keeps the actual big blind and dead poster distinct in personal and archived opponent stats', () => {
    // These posts total the same as a normal SB/BB, but belong to different players.
    const seats = ['BTN','SB','BB','UTG'].map(pos => ({ stack:100, pos }));
    const setup = { seats, sb:1, bb:2, posts:[{ type:2, seat:1, amount:2 }, { type:5, seat:3, amount:1 }] };
    const actions = [{seat:2,type:'fold'}, {seat:3,type:'fold'}, {seat:0,type:'raise',amount:5}, {seat:1,type:'fold'}];
    const replay = { setup, actions, won:{0:5}, refs:[a,b,c,d], observationKey:a, hero:0 };
    const personal = seats.map((_, i) => analyzeHand(replay, i));
    expect(personal.map(s => s.net)).toEqual([3,-2,0,-1]);
    expect(personal.map(s => s.pos)).toEqual(['BTN','BB','UTG','CO']);
    const directory = [person('Self',[a],true), person('Blind',[b]), person('Next',[c]), person('Returning',[d])];
    const archive = [observationFor({replay},'s1')];
    for (const profiles of [opponentProfiles([{replay}],{directory}), opponentProfiles([],{directory,archive})]) {
      const hands = profiles.map(p => p.history[0]);
      expect(hands.map(h => h.position).sort()).toEqual(['BB','CO','UTG']);
      expect(hands.every(h => !h.vpip && !h.pfr && !h.threeBet)).toBe(true);
      expect(hands.filter(h => h.chances).map(h => h.position)).toEqual(['BB']);
    }
  });
  it('replays and compact observations count once, without persisting names, boards or actions in the archive', () => {
    const archive = [observationFor(original,'s1'), observationFor(guest,'s2')];
    expect(observationInputs({hands:archive})).toHaveLength(2);
    expect(JSON.stringify(archive)).not.toMatch(/Reed|board|cards|actions|Hero|stack|won/);
    const other = [person('Self',[b],true),person('Third',[d])];
    const split = [person('James',[a]),person('Jim',[c]),...other];
    const directory = [person('James',[a,c]),...other];
    const [p] = opponentProfiles([original],{directory,archive});
    expect(p.sessions.size).toBe(2);
    expect(p.hands).toBe(2);
    const reloaded = opponentProfiles([],{directory,archive})[0];
    expect(reloaded.streets).toEqual(p.streets);
    expect(profileTrends(reloaded).versus.map(s => s.calls)).toEqual([1,1]);
    expect(profileDraft(reloaded,true).exploit.source.obs).toMatchObject({faced:1,call:1,betOpp:0});
    expect(profileDraft(reloaded).exploit.source.obs).toMatchObject({faced:2,call:2});
    expect(profileTrends(reloaded).periods.map(p => p.first.slice(0,4))).toEqual(['2025','2026']);
    expect(opponentProfiles([],{directory:split,archive}).map(p => p.hands)).toEqual([1,1,1]);
  });
  it('uses archived reads in the solver and trainer without re-counting the same saved replay or merging unverified names', () => {
    const profiles = [person('James',[a,c]),person('Self',[b],true),person('Alex',[d])];
    const archive = [observationFor(original,'s1'),observationFor(guest,'s2')];
    const stats = { opp:{James:[1,0,0,1,1,0,0]} };
    const list = riverReads([{observationKey:a,stats},{observationKey:d,stats},{stats}],profiles,archive);
    expect(list.find(r => r.name === 'James')).toMatchObject({hands:3,faced:3,call:2,fold:1});
    expect(list.find(r => r.name === 'James · unlinked')?.hands).toBe(1);
    expect(list.some(r => r.name === 'Self')).toBe(false);
  });
  it('excludes cold folds after someone raises the opening river bet', () => {
    const replay = {...exampleReplay, refs:[a,b,c], observationKey:a,
      setup:{...exampleReplay.setup,seats:[...exampleReplay.setup.seats,{name:'Third',pos:'BB',stack:180}]},
      actions:[{street:3,seat:1,type:'bet',amount:4}, {street:3,seat:2,type:'raise',amount:12},
        {street:3,seat:0,type:'fold'}, {street:3,seat:1,type:'call'}]};
    const archive = [observationFor({replay},'s1')];
    const directory = [person('James',[a]),person('Self',[b],true),person('Alex',[c])];
    const profiles = opponentProfiles([],{directory,archive});
    expect(profiles.find(r => r.name === 'James').streets[3].faced).toBe(0);
    expect(profiles.find(r => r.name === 'Alex').streets[3]).toMatchObject({faced:1,raise:1});
  });
  it('refuses repeated pagination cursors instead of duplicating observations', async () => {
    vi.stubGlobal('fetch',vi.fn(async () => ok({ hands:[], nextCursor:'repeat' })));
    await expect(loadObservations(signal(),'s1')).rejects.toThrow(/finish loading/);
    expect(fetch.mock.calls[1][0]).toBe('/api/observations?sessionId=s1&cursor=repeat');
  });
});

describe('Playing dates', () => {
  it('parses source timestamps and preserves unknown dates independently of importing and flagging', () => {
    const at = '2025-07-19T10:30:00.000Z';
    for (const value of [Date.parse(at),Date.parse(at)/1000,'20250719103000','2025-07-19 12:30:00+02:00'])
      expect(handDate({ events:[{payload:{timestamp:value}}] })).toBe(at);
    expect(timestamp('2025-02-29')).toBeNull();
    expect(playedTime({createdAt:at, importedAt:at, flaggedAt:at})).toBeNull();
    expect(playedTime({playedAt:null,session:{playedAt:at}})).toBeNull();
    expect(playedTime({replay:{playedAt:null,session:{playedAt:at}}})).toBeNull();
    expect(inPeriod({}, periodBounds({period:'30'}))).toBe(false);
    expect(periodBounds({period:'7'},new Date('2026-01-03T01:00Z'))).toEqual(['2025-12-28','2026-01-03']);
    const row = {replay:exampleReplay, playedAt:at};
    expect(filterHistory([row,{}, {playedAt:at,format:'full-ring'}],{period:'custom',from:'2025-07-19',to:'2025-07-19',format:'heads-up'})).toEqual([row]);
  });
});
