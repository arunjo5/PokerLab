import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignments, groupPlayers, identifyPlayers, loadObservations, markHands, OBSERVE,
  prepareDirectory, privateKey, suggestion } from './playerDirectory.js';
import { screenFile } from './sessionScreen.js';
import { rosterFromHands } from './pokernowImport.js';
import { parseLedger, linkedLedger, ledgerSummary, matchLedger } from './ledgerImport.js';
import { handDate, inPeriod, periodBounds, playedTime, timestamp } from './historyDates.js';
import { filterHistory } from './HistoryFilters.jsx';
import { matchingHand, observationFor, opponentProfiles, profileDraft, profileTrends } from './opponentProfiles.js';
import { historyHero } from './handFormat.js';
import { analyzeHand, riverActions } from './sessionStats.js';
import { riverReads } from './opponentReads.js';
import { exampleReplay } from './playgroundExample.js';
import { editDirectory, observationInputs } from '../../backend/src/lib/players.ts';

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
    expect(() => assignments(d,{ [d.people.get('id-b').ref]:{target:'p1'} })).toThrow(/shared a hand.*Change one of the matches/);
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
    const overlap = linkedLedger(parseLedger(ledgerRows.replace('11:10','10:30')),members).players[0];
    expect(overlap).toMatchObject({ ids:['id-a','id-c'], minutes:90, net:100 });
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
  it('sends only names the server accepts, whatever a player typed at the table', async () => {
    const names = ['\u2068Dan\u2069', 'T\tom', '\u202e', 'x'.repeat(79) + '\u{1F0CF}', 'y'.repeat(120)];
    const log = file(names.map((name, i) => hand(i, actor('id-' + i, name))));
    const d = await prepareDirectory(log, null, 'me', signal());
    const edits = { [d.people.get('id-b').ref]: { name:'\u202aKim\u202c' } };
    const players = identifyPlayers(assignments(d, edits), 'id-0');
    expect(players.map(p => p.name)).toEqual(['Dan', 'Kim', 'Tom', 'Unknown', 'x'.repeat(79), 'y'.repeat(80)]);
    expect(players[0].aliases).toEqual(['Dan']);
    expect(editDirectory([], { op:'identify', players }, true)).toHaveLength(6);
  });
  it('counts the hands of a linked ID that the ledger does not list', async () => {
    const ledger = parseLedger(ledgerRows.replace(/id-a.*\n/, ''));
    for (const [hands, count] of [[[hand(1),hand(2),hand(3,actor('id-c','C'))], 3], [[hand(1),hand(2)], 2]]) {
      const log = file(hands);
      const d = await prepareDirectory(log, ledger, 'me', signal());
      const members = assignments(d, { [d.people.get('id-a').ref]: { peer: 'id-c' } });
      const { matches } = matchLedger(log, linkedLedger(ledger, members));
      expect(matches.find(p => p.id === 'id-c')).toMatchObject({ logId: 'id-a', count });
    }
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
  it('counts an ID that was moved out of your own player like any other player', () => {
    const archive = [observationFor(original,'s1')];
    const james = person('James',[a]), friend = person('Friend',[b]), me = person('Me',[c],true);
    const moved = { ...friend, refs:[{ ...friend.refs[0], other:true }] };
    const read = (directory, rows = [original], history = archive) => opponentProfiles(rows,{directory,archive:history})
      .map(p => [p.name,p.hands,profileTrends(p).versus.map(s => s.faced),p.history[0].shared]);
    const mine = [['James',1,[1,0],true]], theirs = [['Friend',1,[0,2],false],['James',1,[0,1],false]];
    expect(read([james,moved,me],[])).toEqual(theirs);
    expect(read([james,moved,me])).toEqual(theirs);
    expect(read([james,moved,me],[original],[])).toEqual(theirs);
    expect(read([james,moved])).toEqual(theirs);
    // Your own second ID can be saved as an opponent. The seat you chose stays yours.
    expect(read([james,friend,me])).toEqual(mine);
    expect(read([james,friend])).toEqual(mine);
    expect(read([james,{ ...moved, isSelf:true }])).toEqual(mine);
  });
  it('puts a bet of one third of the pot in the same size group with and without its replay', () => {
    // 4 into 12 on the flop and 10 into 20 on the turn.
    const directory = [person('James',[a]),person('Self',[b],true)];
    const archive = [observationFor(original,'s1')];
    for (const [p] of [opponentProfiles([original],{directory}), opponentProfiles([],{directory,archive})]) {
      expect(p.sizes).toEqual([0,2,0,0,0]);
      expect(matchingHand(p.history[0],'size-0')).toBe(false);
      expect(matchingHand(p.history[0],'size-1')).toBe(true);
    }
  });
  it('takes player IDs from table history for replays saved before IDs existed', () => {
    const known = { name:'James', id:'James', refs:[{ref:a,aliases:['Reed']}] }, me = person('Hero',[b],true);
    const { refs:_refs, ...replay } = original.replay, { setup, actions } = replay;
    const read = (row, directory = [known,me]) => opponentProfiles([{...original,replay}],{directory,archive:[row]});
    const row = observationFor(original,'s1');
    // After a dead button an older parser can start at another seat.
    const turned = observationFor({ replay:{...replay, hero:0, refs:[b,a], setup:{...setup,seats:[...setup.seats].reverse()},
      actions:actions.map(x => ({...x,seat:1 - x.seat}))} },'s1');
    expect(turned.seats.map(s => s.ref)).toEqual([b,a]);
    for (const archived of [row,turned]) {
      const [james,...rest] = read(archived);
      expect([james.name,james.hands,rest.length]).toEqual(['James',1,0]);
      expect(profileTrends(james).versus[0]).toMatchObject({target:'you',calls:1});
      // The chosen seat counts as yours even without an own profile.
      expect(profileTrends(read(archived,[known])[0]).versus[0]).toMatchObject({target:'you',calls:1});
    }
    // A reset seat stays out. A nickname that does not fit is not guessed.
    expect(read({...row,seats:[{ref:null,stats:[]},row.seats[1]]})).toEqual([]);
    expect(read(row,[person('James',[a]),me]).map(p => p.name)).toEqual(['Reed']);
  });
  it('uses archived reads in the solver and trainer without re-counting the same saved replay or merging unverified names', () => {
    const profiles = [person('James',[a,c]),person('Self',[b],true),person('Alex',[d])];
    const archive = [observationFor(original,'s1'),observationFor(guest,'s2')];
    const stats = { opp:{James:[1,0,0,1,1,0,0]} };
    const list = riverReads([{observationKey:a,stats},{observationKey:d,stats},{stats}],profiles,archive);
    expect(list.find(r => r.name === 'James')).toMatchObject({hands:3,faced:3,call:2,fold:1});
    expect(list.find(r => r.name === 'James · unlinked')?.hands).toBe(1);
    expect(list.some(r => r.name === 'Self')).toBe(false);
    const stranger = {observationKey:d,stats:{opp:{'James · unlinked':[1,0,0,1,1,0,0]}}};
    const rest = riverReads([stranger,{stats}],profiles,[]);
    expect(rest).toEqual([expect.objectContaining({name:'James · unlinked',hands:2,fold:2})]);
  });
  it('takes corrected counts from table history instead of an older replay', () => {
    const row = observationFor(original,'s1'), [james,hero] = row.seats;
    const read = (stats, self = true) => opponentProfiles([original],{
      directory:[person('James',[a]),person('Hero',[b],self)], archive:[{...row,seats:[{...james,stats},hero]}] });
    // The replay has a raise from the button. The corrected import has a call from the small blind.
    const corrected = [2,2,3,1,0,...james.stats.slice(5)];
    const [p,...rest] = read(corrected);
    expect([p.hands,p.vpip,p.pfr,p.history[0].position,rest.length]).toEqual([1,1,0,'SB',0]);
    expect(p.history[0]).toMatchObject({id:'old',shared:true,river:{villain:'IP'}});
    expect(profileTrends(p).versus[0]).toMatchObject({target:'you',calls:1});
    // The chosen seat counts as yours even without an own profile.
    expect(profileTrends(read(corrected,false)[0]).versus[0]).toMatchObject({target:'you',calls:1});
    // The first format lacks the players per street, so the replay is better.
    expect(read([1,...corrected.slice(1,19)])[0].pfr).toBe(1);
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
  it('counts a fold with no bet in front as a passed-up bet in profiles, table history and saved replays', () => {
    const replay = {...original.replay, actions:[...exampleReplay.actions.slice(0,8),
      {street:3,seat:1,type:'check'}, {street:3,seat:0,type:'fold'}]};
    const directory = [person('Reed',[a]),person('Self',[b],true)];
    const archive = [observationFor({replay},'s1')];
    for (const [p] of [opponentProfiles([{replay}],{directory}), opponentProfiles([],{directory,archive})]) {
      expect(p.streets[3]).toEqual({betOpp:1,bet:0,faced:0,fold:0,call:0,raise:0});
    }
    expect(riverReads([],directory,archive)[0]).toMatchObject({betOpp:1,bet:0,faced:0});
    expect(riverActions(replay,1).Reed).toEqual([1,1,0,0,0,0,0]);
  });
  it('waits out the read limit without losing the pages already loaded', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(ok({ hands:[{handKey:'1'}], nextCursor:'1' }))
        .mockResolvedValueOnce({ ok:false, status:429, headers:new Headers({'Retry-After':'30'}), json:async () => ({ error:'Too many requests' }) })
        .mockResolvedValueOnce(ok({ hands:[{handKey:'2'}], nextCursor:null })));
      const load = loadObservations(signal());
      load.catch(() => {});
      await vi.advanceTimersByTimeAsync(30000);
      expect((await load).map(h => h.handKey)).toEqual(['1','2']);
    } finally { vi.useRealTimers(); }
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
