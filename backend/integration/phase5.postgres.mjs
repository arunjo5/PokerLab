// Uses the real schema and route handlers. No account is borrowed from a
// developer's environment. vitest.postgres.config.ts requires local Postgres.
import { beforeAll, afterAll, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { POST as players, GET as directory } from '@/app/api/players/route'
import { POST as observe, GET as observations } from '@/app/api/observations/route'
import { GET as review, PATCH as flag } from '@/app/api/stats/review/route'
import { GET as library } from '@/app/api/searches/route'
import { POST as save } from '@/app/api/searches/import/route'
import { GET as archive } from '@/app/api/export/route'
import { GET as training, POST as train } from '@/app/api/training/route'

const identity = vi.hoisted(() => ({ id: '' }))
vi.mock('@/auth', () => ({ auth: () => ({ user: identity }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))
const owner = randomUUID(), other = randomUUID()
const key = n => n.toString(16).padStart(64, '0')
const person = (n, name, isSelf = false) => ({ ref: key(n), aliases: [name], isSelf })
const command = (route, body, query = '', method = 'POST') => route(new NextRequest('http://localhost/test' + query, {
  method: body ? method : 'GET', body: body && JSON.stringify(body),
}))
async function read(route, body, query, method) {
  const response = await command(route, body, query, method)
  const result = await response.json()
  expect(response.status, result.error).toBe(200)
  return result
}
const playedAt = '2024-02-01T04:01:00.000Z'
const seat = n => ({ ref: key(n), stats: [1,0,254,255,256,100000] })
const hand = (n, p = 1) => ({
  handKey: key(n), sessionId: 's1', playedAt, unit: '$', format: 'heads-up', seats: [seat(p),seat(2)],
})
beforeAll(async () => {
  vi.stubEnv('POKERLAB_MAX_OBSERVATIONS', '')
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  await prisma.user.createMany({ data: [{ id: owner }, { id: other }] })
  identity.id = owner
})
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [owner,other] } } })
  expect(await prisma.observation.count({ where: { userId: owner } })).toBe(0)
  expect(await prisma.playerDirectory.count({ where: { userId: owner } })).toBe(0)
  vi.unstubAllEnvs()
  await prisma.$disconnect()
})

it('replays overlapping batches exactly once and never merges opponents who shared a deal', async () => {
  const people = [person(1,'Jake'),person(2,'Alex',true),person(3,'RiverKing'),person(4,'Sam'),person(5,'John')]
  const { profiles } = await read(players, { op: 'identify', players: people })
  const [jake, me, river, , john] = profiles
  expect(john.tracked).toBe(false)
  const duplicate = { hands: [hand(1),hand(2,3),hand(3,5)] }
  const attempts = await Promise.all([read(observe,duplicate),read(observe,duplicate)])
  expect(attempts.map(r => r.added).sort()).toEqual([0,3])
  expect((await command(players, { op: 'merge', profileId: me.id, sourceId: jake.id })).status).toBe(409)
  const merged = await read(players, { op: 'merge', profileId: jake.id, sourceId: river.id })
  expect(merged.profiles[0].refs.map(r => r.ref)).toEqual([key(1),key(3)])
  await read(players, { op:'track', profileId:john.id, tracked:true })
  const data = await read(observations)
  expect(data.hands).toEqual(duplicate.hands)
  expect((await command(observe, { hands: [{ ...hand(5), seats:[seat(1),seat(3)] }] })).status).toBe(409)
  await read(players, { op:'unlink', profileId:jake.id, ref:key(3) })
  expect((await read(observations)).hands[1].seats[0].stats).toEqual([])
  identity.id = other
  try {
    expect((await read(directory)).profiles).toEqual([])
    expect((await read(observations)).hands).toEqual([])
    expect((await command(observe,duplicate)).status).toBe(409)
  } finally { identity.id = owner }
})

it('orders by actual dates, preserves missing dates, timestamps flags and exports no matching keys', async () => {
  const board = [{v:'4',s:'d'}]
  const players = [{kind:'hand',hand:[{v:'T',s:'s'},{v:'J',s:'c'}]},null]
  const replay = { actions:[], setup:{ bb:20, seats:[{ name:'J',cards:players[0].hand },{ name:'A' }] }, session:{id:'session1'}, board, refs:[key(1),key(2)], observationKey:key(3) }
  const items = [playedAt, null, '2023-01-01T00:00:00.000Z'].map((at, i) => ({
    handId:'test-'+i, players, board, odds:{}, isReplay:true, replay:{...replay,playedAt:at},
  }))
  const { stored } = await read(save, { preserveExisting:true, items })
  expect((await read(review)).hands.map(r => r.playedAt)).toEqual([playedAt,items[2].replay.playedAt,null])
  const preview = await read(library,undefined,'?limit=2')
  expect(preview.searches.map(r => r.playedAt)).toEqual([playedAt,items[2].replay.playedAt])
  expect((await read(library,undefined,'?cursor='+preview.nextCursor)).searches.map(r => r.playedAt)).toEqual([null])
  expect((await read(review,undefined,'?cursor='+stored[2].id)).hands.map(r=>r.playedAt)).toEqual([null])
  expect((await read(review,undefined,'?sessions=1')).sessions[0].at).toBe(items[2].replay.playedAt)
  const edit = (hero,flagged) => read(flag,{hero,flagged,id:stored[0].id},'','PATCH')
  await edit(0,true)
  await edit(1,true)
  await edit(0,false)
  const first = (await read(review)).hands[0]
  expect(first.replay.reviewFlags).toEqual({1:true})
  expect(Object.keys(first.replay.flaggedAt)).toEqual(['1'])
  expect(Date.parse(first.replay.flaggedAt[1])).toBeGreaterThan(Date.parse(playedAt))
  expect(first.replay.setup.seats.map(s => s.name)).toEqual(['Jake','Alex'])
  expect(preview.searches[0].replay.setup.seats[0].name).toBe('Jake')
  const redated = items.map(h => ({...h,replay:{...h.replay,playedAt:'2022-01-01T00:00:00.000Z'}}))
  const update = await read(save, { preserveExisting:true, items:redated })
  expect(update).toMatchObject({saved:0,duplicates:3})
  const after = (await read(review)).hands
  expect(after.map(r => r.playedAt)).toEqual([playedAt,items[2].replay.playedAt,redated[1].replay.playedAt])
  expect(after[0].replay.reviewFlags).toEqual({1:true})
  const exported = (await read(archive)).hands
  expect(exported).toHaveLength(3)
  for (const h of exported) {
    expect(h.board).toEqual(board)
    expect(h.players).toEqual(players)
    expect(h.replay.refs).toBeUndefined()
    expect(h.replay.observationKey).toBeUndefined()
  }
})

it('archives completed Free reports as monthly counts while retaining quota and retry keys', async () => {
  const mode = 'odds'
  for (let i=0;i<7;i++) {
    const id='set'+i
    await read(train, {op:'start',id,mode,count:2,custom:false})
    const summary = {id,mode,at:new Date().toISOString(),count:2,graded:2,correct:1,ms:100,solved:0,evLoss:0,
      byStreet:[],byPosition:[],weakest:''}
    await read(train, {op:'finish',id,summary,changes:[]})
  }
  const result = await read(training)
  expect(result.history).toHaveLength(5)
  expect(result.remaining).toBe(6)
  const months = await prisma.trainingMonth.findMany({where:{userId:owner}})
  expect(months[0]).toMatchObject({sessions:2,count:4,graded:4,correct:2,ms:200n})
  expect((await read(train, {op:'start',id:'set0',mode,count:2,custom:false})).remaining).toBe(6)
})


it('enforces the optional account budget after dedupe, including concurrent retries', async () => {
  identity.id = other
  vi.stubEnv('POKERLAB_MAX_OBSERVATIONS', '2')
  try {
    await read(players, { op: 'identify', players: [person(1,'Jim'),person(2,'Jay')] })
    const first = {...hand(1), playedAt:null}
    expect(await read(observe,{hands:[first,first,first]})).toEqual({added:1,duplicates:2})
    const attempts = await Promise.all([2,3].map(n => command(observe,{hands:[hand(1),hand(n)]})))
    expect(attempts.map(r => r.status).sort()).toEqual([200,409])
    const failed = await attempts.find(r => r.status === 409).json()
    expect(failed).toMatchObject({code:'observation_limit', cap:2})
    expect((await read(observations)).hands[0].playedAt).toBe(playedAt)
    vi.stubEnv('POKERLAB_MAX_OBSERVATIONS', '1')
    expect(await read(observe,{hands:[hand(1)]})).toEqual({added:0,duplicates:1})
    expect((await command(observe,{hands:[hand(4)]})).status).toBe(409)
    expect((await read(observations)).hands).toHaveLength(2)
  } finally {
    vi.stubEnv('POKERLAB_MAX_OBSERVATIONS', '')
    identity.id = owner
  }
})

it('protects saved co-seats, permits inactive aliases and accepts a ten-seat replay', async () => {
  const newPlayers = [10,11,12,13].map(i => person(i, 'P' + i))
  const { profiles } = await read(players, {op:'identify',players:newPlayers})
  const id = n => profiles.find(p => p.refs[0].ref === key(n)).id
  const seatRefs = [key(10),key(11),key(12),key(13),...Array(6).fill(null)]
  const seats = seatRefs.map((_, i) => ({name:'P' + (10+i),stack:i === 2 ? 0 : 100,sittingOut:i === 3}))
  const items = [{handId:'ten',players:seatRefs.map(() => null),board:[],odds:{},isReplay:true,
    replay:{refs:seatRefs,setup:{seats,bb:1},board:[],actions:[],session:{id:'ten'},playedAt:'2026-01-01T00:00:00.000Z'}}]
  const {stored} = await read(save,{preserveExisting:true,items})
  const preview = (await read(library)).searches[0].replay.setup.seats
  expect(preview).toHaveLength(10)
  expect(preview.filter(s => s.sittingOut)).toHaveLength(2)
  const merge = n => command(players, {op:'merge',profileId:id(10),sourceId:id(n)})
  expect((await merge(11)).status).toBe(409)
  expect((await merge(12)).status).toBe(200)
  expect((await merge(13)).status).toBe(200)
  await read(flag,{id:stored[0].id,hero:9,flagged:true},'','PATCH')
  const reviewed = await read(review,undefined,'?session=ten')
  expect(reviewed.hands[0].replay.reviewFlags).toEqual({9:true})
})
