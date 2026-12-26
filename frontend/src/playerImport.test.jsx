import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UploadModal } from './UploadModal.jsx';
import { privateKey } from './playerDirectory.js';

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
  it('does not create a permanent self link from unconfirmed exporter metadata', async () => {
    const scan = await start([],sent,/All hands/);
    expect(scan.people.some(p => p.isSelf)).toBe(false);
  });
  it('persists the self link only for an explicitly selected seat', async () => {
    const scan = await start([],sent,/sender/);
    expect(scan.people.filter(p => p.isSelf).map(p => p.name)).toEqual(['sender']);
  });
});
