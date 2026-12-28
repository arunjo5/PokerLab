// vitest.postgres.config.ts only accepts a disposable local test database.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { readObservations, recordHands, updatePlayers } from '@/lib/playerStore'

const owner = randomUUID(), other = randomUUID()
const ref = n => n.toString(16).padStart(64, '0')
const person = (n, name, isSelf = false) => ({ ref:ref(n), aliases:[name], isSelf })
const roster = { op:'identify', players:[person(1, 'Me', true), person(2,'Jake'), person(3,'Tom')] }
const seats = roster.players.map(({ ref }, i) => ({ ref, stats:[1,0,i,254,255,100000] }))
const hand = { handKey:ref(4), playedAt:null, format:'short-handed', unit:'$', sessionId:'game1', seats }
const replay = {
  refs:seats.map(s => s.ref), setup:{ seats:[{name:'Me'},{name:'Jake'},{name:'Tom'}] },
  stats:{ hands:1, net:12, opp:{ Jake:[1], Tom:[1] } }, hero:0, actions:[{ seat:2, type:'fold' }],
}
const saved = userId => prisma.search.findFirstOrThrow({where:{userId}})
const observations = async (userId, id = null) => (await readObservations(userId,true,null,id)).hands
beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  await prisma.user.createMany({ data:[{ id:owner },{ id:other }] })
  for (const userId of [owner,other]) {
    await updatePlayers(userId,roster,true)
    await recordHands(userId,[hand])
    await prisma.search.create({data:{ userId, favorite:true, players:[], board:[], odds:{}, isReplay:true, replay }})
  }
})
afterAll(async () => {
  await prisma.user.deleteMany({ where:{ id:{ in:[owner,other] } } })
  await prisma.$disconnect()
})

it('keeps one observation available in every overlapping session and backfills missing dates', async () => {
  const at = '2024-02-01T04:01:00.000Z'
  const result = await recordHands(owner, ['game1','game2','game2','game3'].map(sessionId => ({...hand, sessionId, playedAt:at})))
  expect(result).toEqual({added:0,duplicates:4})
  const history = await observations(owner)
  expect(history).toEqual([{...hand,playedAt:new Date(at)}])
  for (const session of ['game1','game2','game3']) expect(await observations(owner,session)).toEqual(history)
  expect(await observations(owner,'game4')).toEqual([])
  expect(await observations(other,'game2')).toEqual([])
})

it('clears all linked seats, keeps other players and prevents old replays from restoring reads', async () => {
  const { profiles } = await updatePlayers(owner,roster,true)
  const [me,jake,tom] = profiles
  await expect(updatePlayers(owner,{op:'deleteOpponent',profileId:me.id},true)).rejects.toThrow()
  await expect(updatePlayers(owner,{op:'resetAll'},true)).rejects.toThrow()
  const stats = await updatePlayers(owner,{op:'resetStats',profileId:jake.id},true)
  expect(stats.profiles).toEqual(profiles)
  const [old] = await observations(owner)
  expect(old.seats).toEqual([seats[0],{ref:null,stats:[]},seats[2]])
  expect((await saved(owner)).replay).toEqual({...replay,hiddenOpponents:[1],stats:{hands:1,net:12,opp:{Tom:[1]}}})
  await recordHands(owner,[hand,{...hand,handKey:ref(5)}])
  expect((await observations(owner)).map(h => h.seats)).toEqual([old.seats,seats])
  const deleted = await updatePlayers(owner,{op:'deleteOpponent',profileId:jake.id},true)
  expect(deleted.profiles).toEqual([me,tom])
  expect((await observations(owner)).map(h => h.seats)).toEqual([old.seats,old.seats])
  const cleared = await updatePlayers(owner,{op:'resetAll',confirmation:'RESET'},true)
  expect(cleared.profiles).toEqual([me])
  expect(await observations(owner)).toEqual([])
  const after = await saved(owner)
  expect(after.favorite).toBe(true)
  expect(after.replay).toEqual({...replay,hiddenOpponents:[1,0,2],stats:{hands:1,net:12,opp:{}}})
  expect((await saved(other)).replay).toEqual(replay)
  expect(await observations(other)).toEqual([hand])
})
