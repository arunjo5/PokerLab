// Uses the real schema and route handlers. No account is borrowed from a
// developer's environment. vitest.postgres.config.ts requires local Postgres.
import { beforeAll, afterAll, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { POST as players, GET as directory } from '@/app/api/players/route'
import { POST as observe, GET as observations } from '@/app/api/observations/route'
import { GET as review, PATCH as flag } from '@/app/api/stats/review/route'
import { GET as library, POST as favorite } from '@/app/api/searches/route'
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

it('refuses an own seat that shared a saved hand with the owner and changes nothing', async () => {
  identity.id = randomUUID()
  await prisma.user.create({ data: { id: identity.id } })
  try {
    const { profiles } = await read(players, { op:'identify', players:[person(1,'Ann',true)] })
    const seats = ['Ann','Bo','Cy','Di'].map(name => ({ name, stack:100 }))
    const replay = { refs:[1,2,3,4].map(key), actions:[], board:[], setup:{ bb:2, seats }, session:{ id:'s1' } }
    await read(save, { preserveExisting:true, items:[{ handId:'h1', players:seats.map(() => null), board:[], odds:{}, isReplay:true, replay }] })
    const refused = await command(players, { op:'identify', players:[person(2,'Bo',true)] })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code:'seat_conflict', error:expect.stringMatching(/^You’re saved as Ann/) })
    expect((await read(directory)).profiles).toEqual(profiles)
    // Two guests who met were joined, the new own ID is fine.
    const guests = await command(players, { op:'identify', players:[person(9,'Phone',true), ...[1,2].map(n => ({ ...person(n + 2,'Guest'), group:key(3) }))] })
    expect(guests.status).toBe(409)
    expect((await guests.json()).code).toBeUndefined()
  } finally {
    await prisma.user.delete({ where: { id: identity.id } })
    identity.id = owner
  }
})

it('returns a long table history in one response', async () => {
  const userId = identity.id = randomUUID()
  await prisma.user.create({ data: { id: userId } })
  try {
    await read(players, { op: 'identify', players: [person(1,'Jake'),person(2,'Alex',true)] })
    await read(observe, { hands: [hand(1000)] })
    await prisma.$executeRaw`
      INSERT INTO "Observation" ("userId", "handKey", "sessionId", format, slots, counters)
      SELECT ${userId}, int4send(n), 's1', 'heads-up', o.slots, o.counters
      FROM generate_series(1, 1200) n, "Observation" o WHERE o."userId" = ${userId}`
    const page = await read(observations)
    expect(page.hands).toHaveLength(1201)
    expect(page.nextCursor).toBeNull()
  } finally {
    identity.id = owner
    await prisma.user.delete({ where: { id: userId } })
  }
})

it('pages through more than 4,000 observations, overall and for one session', async () => {
  const userId = identity.id = randomUUID()
  await prisma.user.create({ data: { id: userId } })
  try {
    await read(players, { op: 'identify', players: [person(1,'Jake'),person(2,'Alex',true)] })
    const hands = Array.from({ length: 8001 }, (_, i) => ({
      ...hand(1000 + i), sessionId: i < 4001 ? 's1' : 's2', playedAt: i % 2 ? playedAt : null,
    }))
    for (let i = 0; i < hands.length; i += 250) await read(observe, { hands: hands.slice(i, i + 250) })
    await read(observe, { hands: [{ ...hands[8000], sessionId: 's1' }] })
    const next = (cursor, filter = '') => read(observations, undefined, '?cursor=' + cursor + filter)
    const first = await read(observations)
    const second = await next(first.nextCursor)
    const last = await next(second.nextCursor)
    expect([first, second, last].map(p => p.hands.length)).toEqual([4000,4000,1])
    expect([...first.hands, ...second.hands, ...last.hands]).toEqual(hands)
    expect(last.nextCursor).toBeNull()

    const session = await read(observations, undefined, '?sessionId=s1')
    expect(session.hands).toHaveLength(4000)
    const rest = await next(session.nextCursor, '&sessionId=s1')
    expect(rest).toEqual({ hands: [hands[4000],hands[8000]], nextCursor: null })

    // The last hand of a page can disappear before the next one is read.
    await prisma.$executeRaw`DELETE FROM "Observation" WHERE "userId" = ${userId} AND "handKey" = decode(${first.nextCursor}, 'hex')`
    expect((await next(first.nextCursor)).hands).toEqual(second.hands)
  } finally {
    identity.id = owner
    await prisma.user.delete({ where: { id: userId } })
  }
})

it('lists the library by play date, preserves missing dates, timestamps flags and exports no matching keys', async () => {
  const board = [{v:'4',s:'d'}]
  const players = [{kind:'hand',hand:[{v:'T',s:'s'},{v:'J',s:'c'}]},null]
  const replay = { actions:[], setup:{ bb:20, seats:[{ name:'J',cards:players[0].hand },{ name:'A' }] }, session:{id:'session1'}, board, refs:[key(1),key(2)], observationKey:key(3) }
  const items = [playedAt, null, '2023-01-01T00:00:00.000Z'].map((at, i) => ({
    handId:'test-'+i, players, board, odds:{}, isReplay:true, replay:{...replay,playedAt:at},
  }))
  const { stored } = await read(save, { preserveExisting:true, items })
  // Review pages follow the save order, latest first. The browser sorts them by date.
  expect((await read(review)).hands.map(r => r.playedAt)).toEqual([items[2].replay.playedAt,null,playedAt])
  const preview = await read(library,undefined,'?limit=2')
  // Without a play date the library goes by the time of saving, here now.
  expect(preview.searches.map(r => r.playedAt)).toEqual([null,playedAt])
  expect((await read(library,undefined,'?cursor='+preview.nextCursor)).searches.map(r => r.playedAt)).toEqual([items[2].replay.playedAt])
  expect((await read(review,undefined,'?cursor='+stored[2].id)).hands.map(r=>r.playedAt)).toEqual([null,playedAt])
  expect((await read(review,undefined,'?sessions=1')).sessions[0].at).toBe(items[2].replay.playedAt)
  const edit = (hero,flagged) => read(flag,{hero,flagged,id:stored[0].id},'','PATCH')
  await edit(0,true)
  await edit(1,true)
  await edit(0,false)
  const first = (await read(review)).hands[2]
  expect(first.replay.reviewFlags).toEqual({1:true})
  expect(Object.keys(first.replay.flaggedAt)).toEqual(['1'])
  expect(Date.parse(first.replay.flaggedAt[1])).toBeGreaterThan(Date.parse(playedAt))
  expect(first.replay.setup.seats.map(s => s.name)).toEqual(['Jake','Alex'])
  expect(preview.searches[0].replay.setup.seats[0].name).toBe('Jake')
  const redated = items.map(h => ({...h,replay:{...h.replay,playedAt:'2022-01-01T00:00:00.000Z'}}))
  const update = await read(save, { preserveExisting:true, items:redated })
  expect(update).toMatchObject({saved:0,duplicates:3})
  const after = (await read(review)).hands
  expect(after.map(r => r.playedAt)).toEqual([items[2].replay.playedAt,redated[1].replay.playedAt,playedAt])
  expect(after[2].replay.reviewFlags).toEqual({1:true})
  const exported = (await read(archive)).hands
  expect(exported).toHaveLength(3)
  for (const h of exported) {
    expect(h.board).toEqual(board)
    expect(h.players).toEqual(players)
    expect(h.replay.refs).toBeUndefined()
    expect(h.replay.observationKey).toBeUndefined()
  }
})

it('adds a saved opponent to the owner on request, unless a saved hand shows both', async () => {
  const { profiles } = await read(directory)
  const claim = n => command(players, { op:'identify', linkSelf:true,
    players:[{ ...person(n,'Alex',true), profileId:profiles.find(p => p.refs[0].ref === key(n)).id }] })
  expect((await claim(1)).status).toBe(409)
  expect((await read(directory)).profiles).toEqual(profiles)
  const { profiles:after } = await (await claim(4)).json()
  expect(after.find(p => p.isSelf).refs.map(r => r.ref)).toEqual([key(2),key(4)])
  expect(after.some(p => p.name === 'Sam')).toBe(false)
})

it('keeps Free reports for a later upgrade and turns only those past the storage limit into monthly counts', async () => {
  const mode = 'odds'
  const complete = async i => {
    const id='set'+i
    await read(train, {op:'start',id,mode,count:2,custom:false})
    const summary = {id,mode,at:new Date().toISOString(),count:2,graded:2,correct:1,ms:100,solved:0,evLoss:0,
      byStreet:[],byPosition:[],weakest:''}
    await read(train, {op:'finish',id,summary,changes:[]})
    return summary
  }
  const setPlan = (plan, planExpiresAt = null) => prisma.user.update({where:{id:owner},data:{plan,planExpiresAt}})
  const upgrade = () => setPlan('pro', new Date(Date.now() + 86400000))
  let summary
  for (let i=0;i<7;i++) summary = await complete(i)
  const free = await read(training)
  expect(free.history).toHaveLength(5)
  expect(free.remaining).toBe(6)
  expect(free).not.toHaveProperty('months')
  await upgrade()
  expect(await read(training)).toMatchObject({history:{length:7},months:[]})

  await setPlan('free')
  const later = new Date(Date.now() + 3600000)
  await prisma.trainingSession.createMany({data:Array.from({length:994}, (_, i) => ({
    userId:owner,id:'later'+i,mode,count:2,custom:false,free:true,charged:0,startedAt:later,finishedAt:later,
    summary:{...summary,id:'later'+i},
  }))})
  await complete(7)
  expect((await read(training)).history).toHaveLength(5)
  expect(await prisma.trainingSession.count({where:{userId:owner,summary:{not:Prisma.DbNull}}})).toBe(1000)
  expect((await read(train, {op:'start',id:'set0',mode,count:2,custom:false})).remaining).toBe(4)
  await upgrade()
  const { months } = await read(training)
  expect(months).toEqual([{month:expect.stringMatching(/-01T00:00:00.000Z$/),mode,sessions:2,count:4,graded:4,correct:2}])
  await setPlan('free')
})

it('finishes two runs of one account at the same time', async () => {
  const id = randomUUID()
  await prisma.user.create({ data: { id } })
  identity.id = id
  const start = id => read(train, {op:'start',id,mode:'odds',count:1,custom:false})
  const summary = id => ({id,mode:'odds',at:playedAt,count:1,graded:1,correct:1,ms:100,solved:0,evLoss:0,byStreet:[],byPosition:[],weakest:''})
  const finish = id => command(train, {op:'finish',id,changes:[],summary:summary(id)})
  // At the storage limit every finish also turns the oldest report into a monthly count.
  const older = new Date(playedAt)
  await prisma.trainingSession.createMany({data:Array.from({length:1000}, (_, i) => ({
    userId:id,id:'old'+i,mode:'odds',count:1,custom:false,free:true,charged:0,startedAt:older,finishedAt:older,summary:summary('old'+i),
  }))})
  try {
    for (let i=0;i<10;i++) {
      await start('a'+i)
      await start('b'+i)
      const answers = await Promise.all([finish('a'+i),finish('b'+i)])
      expect(answers.map(r => r.status)).toEqual([200,200])
    }
    expect(await prisma.trainingMonth.findMany({where:{userId:id}})).toMatchObject([{sessions:20}])
  } finally {
    identity.id = owner
    await prisma.user.delete({where:{id}})
  }
})

it('pages past a mistake that another tab removed or rescheduled', async () => {
  identity.id = other
  try {
    await prisma.user.update({ where:{id:other}, data:{plan:'pro',planExpiresAt:new Date(Date.now()+864e5)} })
    const dueAt = n => new Date(Date.UTC(2026,0,1,0,n >> 2))
    await prisma.trainingMistake.createMany({ data:Array.from({length:1002},(_,n) => {
      const key = 'k' + String(n).padStart(4,'0')
      return {userId:other,key,item:{key},dueAt:dueAt(n)}
    }) })
    const first = await read(training)
    await read(train,{op:'remove',key:first.bank[499].key})
    const second = await read(training,undefined,'?cursor='+first.nextCursor)
    expect(second.bank.map(b => b.key)).toEqual(Array.from({length:500},(_,i) => 'k' + String(500+i).padStart(4,'0')))
    await prisma.trainingMistake.update({ where:{userId_key:{userId:other,key:'k0999'}}, data:{dueAt:dueAt(9999)} })
    expect((await read(training,undefined,'?cursor='+second.nextCursor)).bank.map(b => b.key)).toEqual(['k1000','k1001','k0999'])
  } finally {
    await prisma.trainingMistake.deleteMany({ where:{userId:other} })
    await prisma.user.update({ where:{id:other}, data:{plan:'free',planExpiresAt:null} })
    identity.id = owner
  }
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
  // Seats that were not dealt in can share a profile. Two active ones cannot.
  expect(await read(save,{preserveExisting:true,items})).toMatchObject({saved:0,duplicates:1})
  const clash = structuredClone(items[0])
  clash.handId = 'clash'
  for (const seat of clash.replay.setup.seats) Object.assign(seat,{stack:100,sittingOut:false})
  const before = await prisma.search.count({where:{userId:owner}})
  for (const refused of [await command(save,{preserveExisting:true,items:[clash]}), await command(favorite,{...clash,favorite:true})]) {
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({code:'session_conflict',error:expect.stringMatching(/same hand/)})
  }
  expect(await prisma.search.count({where:{userId:owner}})).toBe(before)
  await read(flag,{id:stored[0].id,hero:9,flagged:true},'','PATCH')
  const reviewed = await read(review,undefined,'?session=ten')
  expect(reviewed.hands[0].replay.reviewFlags).toEqual({9:true})
})

it('waits for a slow change to the same account instead of failing after five seconds', async () => {
  let locked
  const ready = new Promise(resolve => { locked = resolve })
  const change = prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${owner} FOR UPDATE`
    locked()
    await new Promise(resolve => setTimeout(resolve, 5500))
  }, { timeout: 20000 })
  await ready
  const [saved, started] = await Promise.all([
    command(observe, { hands: [hand(900)] }),
    command(train, { op:'start', id:'waiting', mode:'odds', count:1, custom:false }),
  ])
  await change
  expect([saved.status, started.status]).toEqual([200,200])
  expect(await saved.json()).toEqual({ added:1, duplicates:0 })
}, 20000)
