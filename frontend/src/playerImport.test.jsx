import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PlayerMatch } from './PlayerMatch.jsx';
import { UploadModal } from './UploadModal.jsx';
import { privateKey } from './playerDirectory.js';
import { reviewPlayers } from './reviewSession.js';

function deal(number, a, b) {
  return {
    id:'hand-'+number, number, dealerSeat:0, smallBlind:1, bigBlind:2,
    players:[{ id:a, seat:0, name:a, stack:100, hand:['Ks','Jd'] },{ id:b, seat:1, name:b, stack:100 }],
    events:[{payload:{type:11,seat:0}},{payload:{type:10,seat:1,value:2}}],
  };
}
async function start(players, log, name) {
  const profiles = await Promise.all(players.map(async ([id, name, isSelf]) => ({
    id, name, isSelf, refs:[{ref:await privateKey('account','player',id), aliases:[id]}],
  })));
  vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles})})));
  const onScreen = vi.fn();
  const {container} = render(<UploadModal open account="account" onScreen={onScreen} onClose={vi.fn()}/>);
  const file = new File([JSON.stringify(log)],'hands.json',{type:'application/json'});
  fireEvent.change(container.querySelector('input[type=file]'), {target:{files:[file]}});
  fireEvent.click(await screen.findByRole('button',{name}));
  await waitFor(() => expect(onScreen).toHaveBeenCalledTimes(1));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('/api/players');
  return onScreen.mock.calls[0][0];
}
beforeEach(() => vi.stubGlobal('crypto',webcrypto));
afterEach(() => vi.unstubAllGlobals());
describe('PokerNow account ownership', () => {
  const players = [['mine','Alex',true]];
  const sent = {playerId:'sender', hands:[deal(1,'sender','other')]};
  it('does not make another exporter the account owner on All hands', async () => {
    const scan = await start(players,sent,/All hands.*Observe only/);
    expect(scan.observe).toBe(true);
    expect(scan.report).toBeNull();
    expect(scan.people.some(p => p.isSelf)).toBe(false);
    expect(scan.rows[0].replay.hero).toBeNull();
  });
  it('uses your recognized seat when someone else exported the log', async () => {
    const scan = await start(players,{...sent,hands:[...sent.hands,deal(2,'mine','sender')]},/All hands/);
    expect(scan.report.hands.map(h => h.number)).toEqual([2]);
    expect(scan.report.absent).toBe(1);
    expect(scan.people.filter(p => p.isSelf).map(p => p.name)).toEqual(['Alex']);
  });
  it('does not take the exporter for the owner while the saved players cannot be loaded', async () => {
    const mine = {id:'me', name:'Alex', isSelf:true, refs:[{ref:await privateKey('account','player','mine'), aliases:['mine']}]};
    vi.stubGlobal('fetch', vi.fn(async () => ({ok:true, json:async () => ({profiles:[mine]})}))
      .mockResolvedValueOnce({ok:false, status:500, json:async () => ({})}));
    const {container} = render(<UploadModal open account="account" onScreen={vi.fn()} onClose={vi.fn()}/>);
    const file = new File([JSON.stringify({...sent, hands:[deal(1,'mine','sender')]})],'hands.json');
    fireEvent.change(container.querySelector('input[type=file]'), {target:{files:[file]}});
    expect(await screen.findByRole('button',{name:/All hands.*Observe only/})).toBeVisible();
    expect(screen.queryByText('you')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Try again'}));
    expect(await screen.findByRole('button',{name:/^Alex/})).toHaveTextContent('you');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('names the bomb pots of the log by the private key that table history uses', async () => {
    const log = {playerId:'mine',hands:[deal(1,'mine','other'),{...deal(2,'mine','other'),bombPot:true}]};
    const scan = await start(players,log,/^Alex/);
    expect(scan.sides).toEqual([await privateKey('account','hand','hand-2')]);
    expect(scan.table.map(row => row.replay.observationKey)).toEqual([await privateKey('account','hand','hand-1')]);
  });
  it('does not create a permanent self link from unconfirmed exporter metadata', async () => {
    const scan = await start([],sent,/All hands/);
    expect(scan.people.some(p => p.isSelf)).toBe(false);
    expect(scan.people.filter(p => p.group === scan.seat).map(p => p.name)).toEqual(['sender']);
  });
  it('names two linked IDs that shared a hand and says where to separate them', async () => {
    const refs = await Promise.all(['mia-00001','alex-0002'].map(async id => ({ref:await privateKey('account','player',id),aliases:[id]})));
    vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles:[{id:'me',name:'Mia',isSelf:true,refs}]})})));
    const log = {playerId:'mia-00001',hands:[deal(1,'mia-00001','alex-0002')]};
    const {container} = render(<UploadModal open account="account" onScreen={vi.fn()} onClose={vi.fn()}/>);
    fireEvent.change(container.querySelector('input[type=file]'),{target:{files:[new File([JSON.stringify(log)],'hands.json')]}});
    const alert = await screen.findByRole('alert');
    const [mia, alex] = refs.map(r => '…' + r.ref.slice(-6));
    expect(alert).toHaveTextContent('alex-0002 (' + alex + ') and mia-00001 (' + mia + ') shared a hand, but both are linked to Mia (you). ' +
      'Separate them under Analytics, Opponents, Manage players');
  });
  it('names both people when an older link adds up their ledger rows', async () => {
    const refs = await Promise.all(['ann','bo'].map(async id => ({ref:await privateKey('account','player',id),aliases:[id]})));
    vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles:[{id:'me',name:'Ann',isSelf:true,refs}]})})));
    const rows = ['name,id,start,end,buyIn,buyOut','Ann,ann,2026-05-01 20:00,2026-05-01 23:00,10000,5000','Bo,bo,2026-05-01 20:10,2026-05-01 23:00,10000,25000'];
    const {container} = render(<UploadModal open account="account" onScreen={vi.fn()} onClose={vi.fn()}/>);
    fireEvent.change(container.querySelector('input[type=file]'),{target:{files:[new File([rows.join('\n')],'ledger.csv')]}});
    expect((await screen.findByText('Ann')).closest('button')).toHaveTextContent(/^Ann · Bo.*Buy-in \$200\.00.*Net \$100\.00$/);
  });
  it('offers a choice of players when the exporter was never dealt in', async () => {
    const scan = await start([],{...sent,playerId:'watcher'},/All hands/);
    expect(scan.observe).toBe(false);
    expect(scan.report).toBeNull();
    expect(scan.rows[0].replay.heroAbsent).toBeUndefined();
    expect(reviewPlayers(scan.rows).choices.map(p => p.label)).toEqual(['sender','other']);
  });
  it('persists the self link only for an explicitly selected seat', async () => {
    const scan = await start([],sent,/sender/);
    expect(scan.people.filter(p => p.isSelf).map(p => p.name)).toEqual(['sender']);
  });
  it.each([
    ['adds the name used in this file to a different saved name','sender',/^Old Sam · sender/],
    ['shows a name once if the file uses the saved one','other',/^other ?1 hand/],
  ])('%s', async (_,id,name) => {
    const scan = await start([...players,['sender','Old Sam',false],['other','other',false]],sent,name);
    expect(scan.people.filter(p => p.isSelf).map(p => p.profileId)).toEqual([id]);
  });
  it.each([[true,'Maybe: you (Alex)?'],[false,'Maybe: Alex?']])('says when a suggested name is your own player (%s)', async (isSelf,label) => {
    const maybe = {id:'p1',name:'Alex',isSelf,refs:[]};
    const person = {id:'stranger',ref:'r1',name:'alex2',aliases:['alex2'],conflicts:new Set(),maybe};
    render(<PlayerMatch directory={{people:new Map([['stranger',person]]),profiles:[maybe]}} edits={{}} change={vi.fn()}/>);
    fireEvent.click(screen.getByText('Match players'));
    expect(await screen.findByRole('button',{name:label})).toBeInTheDocument();
  });
});

describe('PokerNow ledgers without a hand log', () => {
  async function open(players = []) {
    const profiles = await Promise.all(players.map(async ([id, name, isSelf]) => ({
      id, name, isSelf, refs:[{ref:await privateKey('account','player',id), aliases:[id]}],
    })));
    vi.stubGlobal('fetch',vi.fn(async () => ({ok:true,json:async () => ({profiles})})));
    const {container} = render(<UploadModal open account="account" onScreen={vi.fn()} onClose={vi.fn()}/>);
    const add = (text, name) => fireEvent.change(container.querySelector('input[type=file]'), {target:{files:[new File([text],name)]}});
    add('player_nickname,player_id,buy_in,buy_out\nSam,other,100,150\nplayer_test01,mine,100,50','ledger.csv');
    await screen.findByText('Add PokerNow hand log');
    return add;
  }
  it('marks the row of your own profile', async () => {
    await open([['mine','Alex',true]]);
    expect(screen.getAllByText('you')).toHaveLength(1);
    expect(screen.getByRole('button',{name:/Alex/})).toHaveTextContent('you');
  });
  it('marks no row while your player is unknown', async () => {
    await open();
    expect(screen.getByRole('button',{name:/player_test01/})).toBeVisible();
    expect(screen.queryByText('you')).toBeNull();
  });
  it('says that links are remembered only with a hand log', async () => {
    const add = await open();
    fireEvent.click(screen.getByText('Match players'));
    expect(await screen.findByText(/These choices apply to this import only\. To remember them, add the hand log/)).toBeVisible();
    add(JSON.stringify({playerId:'mine',hands:[deal(1,'mine','other')]}),'hands.json');
    await screen.findByText('Use log only');
    if (!screen.queryByText(/Give guests a name/)) fireEvent.click(screen.getByText('Match players'));
    expect(await screen.findByText(/Save the session or the table’s player stats to remember these choices/)).toBeVisible();
  });

  it('gives each player of one game a separate session and keeps it for later exports', async () => {
    const game = {gameId:'pglGame', hands:[deal(1,'ann','cat'),deal(2,'bob','cat')]};
    const later = {gameId:'pglGame', hands:[deal(3,'ann','cat')]};
    const keys = [];
    for (const [log, name] of [[game,/ann/],[game,/bob/],[later,/ann/]]) {
      keys.push((await start([],log,name)).gameKey);
      cleanup();
    }
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
  });
});
