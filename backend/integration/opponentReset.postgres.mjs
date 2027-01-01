// vitest.postgres.config.ts only accepts a disposable local test database.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { readObservations, readPlayers, recordHands, resetIdentity, updatePlayers } from '@/lib/playerStore'

const owner = randomUUID(), other = randomUUID(), personal = randomUUID()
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
  await prisma.user.createMany({ data:[{ id:owner },{ id:other },{ id:personal }] })
  for (const userId of [owner,other,personal]) {
    await updatePlayers(userId,roster,true)
    await recordHands(userId,[hand])
    await prisma.search.create({data:{ userId, favorite:true, players:[], board:[], odds:{}, isReplay:true, replay }})
  }
})
afterAll(async () => {
  await prisma.user.deleteMany({ where:{ id:{ in:[owner,other,personal] } } })
  await prisma.$disconnect()
})

it('resets opponents when a saved name has an emoji at the 40-character limit', async () => {
  const userId = randomUUID(), long = 'c'.repeat(39) + '\u{1F0CF} from Friday'
  await prisma.user.create({ data:{ id:userId } })
  await updatePlayers(userId,{op:'identify',players:[person(1,'Me',true),{...person(2,'Jake'),name:long}]},true)
  await prisma.search.create({data:{ userId, players:[], board:[], odds:{}, isReplay:true, replay:{ ...replay,
    refs:[ref(1),ref(2)], setup:{seats:[{name:'Me'},{name:long}]}, stats:{opp:{['c'.repeat(39)]:[1]}} } }})
  await updatePlayers(userId,{op:'resetAll',confirmation:'RESET'},true)
  expect((await saved(userId)).replay).toMatchObject({hiddenOpponents:[0,1],stats:{opp:{}}})
  await prisma.user.delete({ where:{ id:userId } })
})

it('forgets only personal links while retaining sessions, bankroll and other seats through slot reuse', async () => {
  const userId = personal
  const { profiles:[me,jake,tom] } = await updatePlayers(userId,{op:'identify',players:[person(6,'Alt',true)]},true)
  const second = { ...hand, handKey:ref(7), seats:[{ ...seats[0], ref:ref(6) }, ...seats.slice(1)] }
  await recordHands(userId,[second])
  const alt = await prisma.search.create({data:{ userId, players:[], board:[], odds:{}, isReplay:true,
    playerNames:['Alt','Jake','Tom'], replay:{ ...replay, refs:second.seats.map(s => s.ref),
      setup:{seats:[{name:'Alt',cards:[1,2]},{name:'Jake'},{name:'Tom'}]} } }})
  const session = await prisma.importSession.create({data:{userId,id:'game1',label:'Saved',importedAt:new Date(),
    expected:1,received:1,complete:true,upload:new Date(),hands:{create:{handId:'h1',data:Buffer.from([1])}}},include:{hands:true}})
  const ledger = await prisma.ledgerEntry.create({data:{userId,key:'one',sessionId:'game1',summary:{net:12}}})
  const reset = {op:'resetIdentity',profileId:me.id,confirmation:'RESET IDENTITY'}
  await expect(resetIdentity(userId,{...reset,profileId:jake.id})).rejects.toThrow()
  await expect(resetIdentity(userId,{...reset,confirmation:'RESET'})).rejects.toThrow()
  expect(await observations(userId)).toEqual([hand,second])

  const unlink = {op:'unlinkSelf',profileId:me.id,ref:ref(6)}
  await resetIdentity(userId,unlink)
  await expect(resetIdentity(userId,unlink)).rejects.toThrow()
  expect((await readPlayers(userId,true)).profiles).toEqual([{...me,refs:[me.refs[0]]},jake,tom])
  const forgotten = [{ref:null,stats:[],self:true},seats[1],seats[2]]
  // The replacement takes the now-free highest slot. Old observations must stay detached.
  await updatePlayers(userId,{op:'identify',players:[person(8,'New')]},true)
  expect(await observations(userId)).toEqual([hand,{...second,seats:forgotten}])
  const updated = await prisma.search.findUniqueOrThrow({where:{id:alt.id}})
  expect(updated.playerNames).toEqual(['You','Jake','Tom'])
  expect(updated.replay).toEqual({...replay,refs:[null,ref(2),ref(3)],hiddenOpponents:[0],
    setup:{seats:[{name:'You',cards:[1,2]},{name:'Jake'},{name:'Tom'}]}})
  await resetIdentity(userId,reset)
  expect((await readPlayers(userId,true)).profiles.map(p => p.name)).toEqual(['Jake','Tom','New'])
  expect((await observations(userId)).map(h => h.seats)).toEqual([forgotten,forgotten])
  const original = await prisma.search.findFirstOrThrow({where:{userId,favorite:true}})
  expect(original.replay).toEqual({...replay,refs:[null,ref(2),ref(3)],hiddenOpponents:[0],
    setup:{seats:[{name:'You'},{name:'Jake'},{name:'Tom'}]}})
  expect(await prisma.ledgerEntry.findFirst({where:{userId}})).toEqual(ledger)
  expect(await prisma.importSession.findFirst({where:{userId},include:{hands:true}})).toEqual(session)
  await updatePlayers(userId,{op:'resetStats',profileId:jake.id},true)
  const masked = [forgotten[0],{ref:null,stats:[]},seats[2]]
  expect((await observations(userId)).map(h => h.seats)).toEqual([masked,masked])
  expect((await saved(other)).replay).toEqual(replay)
  expect(await observations(other)).toEqual([hand])
})

it('keeps the history of a seat that was chosen as your own by mistake and then separated', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId}})
  try {
    const { profiles:[me,jake,tom] } = await updatePlayers(userId,roster,true)
    await recordHands(userId,[hand])
    const { profiles } = await updatePlayers(userId,{op:'unlink',profileId:me.id,ref:ref(1)},true)
    expect(profiles).toMatchObject([jake,tom,{name:'Me',isSelf:false,tracked:true,refs:me.refs}])
    expect(await observations(userId)).toEqual([hand])
  } finally { await prisma.user.delete({where:{id:userId}}) }
})

it('anonymizes a full Pro library across batch boundaries and keeps every hand', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId,plan:'pro'}})
  try {
    const { profiles:[me] } = await updatePlayers(userId,roster,true)
    await prisma.$executeRaw`
      INSERT INTO "Search" (id, "userId", players, board, odds, "isReplay", replay)
      SELECT ${userId} || n::text, ${userId}, '[]', '[]', '{}', true, ${JSON.stringify(replay)}::jsonb
      FROM generate_series(1, 10000) n`
    await prisma.$executeRaw`
      INSERT INTO "Observation" ("userId", "handKey", "sessionId", format, slots, counters)
      SELECT ${userId}, int4send(n), 'game', 'short-handed', ARRAY[0,1,2], decode('010101020103','hex')
      FROM generate_series(1, 10000) n`
    await resetIdentity(userId,{op:'resetIdentity',profileId:me.id,confirmation:'RESET IDENTITY'})
    const [counts] = await prisma.$queryRaw`
      SELECT count(*)::int AS total, count(*) FILTER (
        WHERE replay#>>'{setup,seats,0,name}' = 'You' AND replay#>'{refs,0}' = 'null'::jsonb
          AND replay#>>'{refs,1}' = ${ref(2)} AND replay#>>'{stats,net}' = '12'
      )::int AS anonymous FROM "Search" WHERE "userId" = ${userId}`
    expect(counts).toEqual({total:10000,anonymous:10000})
    expect(await prisma.observation.count({where:{userId,slots:{equals:[-2,1,2]}}})).toBe(10000)
  } finally { await prisma.user.delete({where:{id:userId}}) }
}, 30000)

it('removes the forgotten nickname from the own seat of hands saved before IDs existed', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId}})
  try {
    const { profiles:[me] } = await updatePlayers(userId,roster,true)
    const { refs:_refs, ...old } = replay
    const hands = [old, {...old,hero:1}, {...old,hero:null}, replay]
    await prisma.search.createMany({data:hands.map((replay,i) => ({ userId, players:[], board:[], odds:{}, isReplay:true, replay, createdAt:new Date(i) }))})
    await resetIdentity(userId,{op:'resetIdentity',profileId:me.id,confirmation:'RESET IDENTITY'})
    const rows = await prisma.search.findMany({where:{userId},orderBy:{createdAt:'asc'}})
    expect(rows.map(r => r.replay.setup.seats[0].name)).toEqual(['You','Me','Me','You'])
    expect(rows[1].replay).toEqual(hands[1])
  } finally { await prisma.user.delete({where:{id:userId}}) }
})

it('reads a long history only once while clearing an opponent', async () => {
  const userId = randomUUID(), count = 10000
  const { $transaction:transaction } = prisma
  const rowsRead = async tx => (await tx.$queryRaw`SELECT (seq_tup_read + idx_tup_fetch)::int AS rows
    FROM pg_stat_xact_user_tables WHERE relname = 'Observation'`)[0].rows
  let rows
  await prisma.user.create({data:{id:userId}})
  try {
    const { profiles:[,jake] } = await updatePlayers(userId,roster,true)
    await prisma.$executeRaw`
      INSERT INTO "Observation" ("userId", "handKey", "sessionId", format, slots, counters)
      SELECT ${userId}, int4send(n), 'game', 'short-handed', ARRAY[0,1,2], decode('010101020103','hex')
      FROM generate_series(1, ${count}::int) n`
    await prisma.$executeRaw`ANALYZE "Observation"`
    prisma.$transaction = (run,options) => transaction.call(prisma,async tx => {
      // Keep the plan independent of the other tests that share this table.
      await tx.$queryRaw`SELECT set_config('enable_' || name, 'off', true)
        FROM unnest(ARRAY['seqscan','bitmapscan','sort','hashjoin','mergejoin']) name`
      const before = await rowsRead(tx)
      const result = await run(tx)
      rows = await rowsRead(tx) - before
      return result
    },options)
    await updatePlayers(userId,{op:'deleteOpponent',profileId:jake.id},true)
    expect(await prisma.observation.count({where:{userId,slots:{equals:[0,-1,2]}}})).toBe(count)
    // Once to find each hand and once to update it.
    expect(rows).toBeLessThan(3 * count)
  } finally {
    prisma.$transaction = transaction
    await prisma.user.delete({where:{id:userId}})
  }
}, 30000)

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

it('stores a deal with one blank seat and keeps the counters of the other players', async () => {
  const blank = { ...hand, handKey:ref(9), sessionId:'game9', seats:[seats[0],{ref:null,stats:[]},seats[2]] }
  expect(await recordHands(other,[blank])).toEqual({added:1,duplicates:0})
  expect(await observations(other,'game9')).toEqual([blank])
  await prisma.observation.deleteMany({where:{userId:other,sessionId:'game9'}})
})

it('still refuses to merge tablemates after their statistics were reset, across batch boundaries', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId}})
  try {
    const { profiles:[,jake,tom] } = await updatePlayers(userId,roster,true)
    await prisma.$executeRaw`
      INSERT INTO "Observation" ("userId", "handKey", "sessionId", format, slots, counters)
      SELECT ${userId}, int4send(n), 'game', 'short-handed', ARRAY[0,1,2], decode('010101020103','hex')
      FROM generate_series(1, 1001) n`
    await updatePlayers(userId,{op:'resetStats',profileId:jake.id},true)
    expect(await prisma.observation.count({where:{userId,counters:{equals:Buffer.from('0101000103','hex')}}})).toBe(1001)
    expect((await observations(userId))[0].seats[1]).toEqual({ref:null,stats:[]})
    await expect(updatePlayers(userId,{op:'merge',profileId:tom.id,sourceId:jake.id},true)).rejects.toThrow(/same hand/)
    // A deleted seat number can be given to a new ID, so it must not stay.
    await updatePlayers(userId,{op:'deleteOpponent',profileId:jake.id},true)
    expect(await prisma.observation.count({where:{userId,slots:{equals:[0,-1,2]}}})).toBe(1001)
  } finally { await prisma.user.delete({where:{id:userId}}) }
})

it('replaces counters from an older parser on a later import, except in hands with a cleared seat', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId}})
  try {
    const { profiles:[,jake] } = await updatePlayers(userId,roster,true)
    const better = {...hand,unit:'chips',seats:[2,0,1].map((n,i) => ({ref:seats[n].ref,stats:[2,i,300]}))}
    await recordHands(userId,[hand])
    expect(await recordHands(userId,[better])).toEqual({added:0,duplicates:1})
    expect(await observations(userId)).toEqual([better])
    // An older tab still sends the previous format. A review that was open
    // during a reset can send a blank seat.
    const blank = {...better,seats:better.seats.map((s,i) => i === 1 ? {...s,stats:[]} : s)}
    for (const worse of [hand,blank]) await recordHands(userId,[worse])
    expect(await observations(userId)).toEqual([better])
    await updatePlayers(userId,{op:'resetStats',profileId:jake.id},true)
    const cleared = await observations(userId)
    for (const same of [better,hand]) await recordHands(userId,[same])
    expect(await observations(userId)).toEqual(cleared)
    // Its unit is not a read on anybody, so a corrected currency still arrives.
    for (const unit of ['$',null]) await recordHands(userId,[{...better,unit}])
    expect(await observations(userId)).toEqual(cleared.map(h => ({...h,unit:'$'})))
  } finally { await prisma.user.delete({where:{id:userId}}) }
})

it('keeps the currency of a played game when its log is only watched', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId}})
  try {
    await updatePlayers(userId,roster,true)
    await recordHands(userId,[{...hand,unit:'€'}])
    const watched = {...hand,unit:null,seats:seats.map(s => ({...s,stats:[2,...s.stats.slice(1)]}))}
    await recordHands(userId,[watched,{...watched,handKey:ref(5)}])
    expect((await observations(userId)).map(h => [h.unit,h.seats[0].stats[0]])).toEqual([['€',2],[null,2]])
    // A report comes with a unit, dollars included.
    await recordHands(userId,[{...watched,unit:'$'}])
    expect((await observations(userId))[0].unit).toBe('$')
  } finally { await prisma.user.delete({where:{id:userId}}) }
})

it('drops bomb pots that an older release stored as ordinary hands', async () => {
  const userId = randomUUID()
  await prisma.user.create({data:{id:userId}})
  try {
    await updatePlayers(userId,roster,true)
    const bombs = [5,6].map(n => ({...hand,handKey:ref(n)}))
    await recordHands(userId,[hand,...bombs])
    expect(await recordHands(userId,[hand],false,[ref(5),ref(7)])).toEqual({added:0,duplicates:1})
    expect(await observations(userId)).toEqual([hand,bombs[1]])
    // A game of nothing but bomb pots has no other hands to send.
    expect(await recordHands(userId,[],false,[ref(6)])).toEqual({added:0,duplicates:0})
    expect(await observations(userId)).toEqual([hand])
  } finally { await prisma.user.delete({where:{id:userId}}) }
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
