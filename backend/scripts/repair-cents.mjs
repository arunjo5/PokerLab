// One-off repair. The PokerNow text importer used to save 2.00 as 2 instead of
// 200 hundredths. Correct cash hands hold whole numbers only, so a fraction
// marks an old one. Prints counts. Add --write to change the rows. An account
// with a hand that cannot be read is named and left alone. So are the hands
// counted as unclear, which could be old or correct.
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { PrismaClient } from '@prisma/client'

// The importer has been right since this release.
const RIGHT = new Date('2026-12-28T10:00:00Z')

const cents = n => typeof n === 'number' ? Math.round(n * 100) : n
const fraction = values => values.some(n => typeof n === 'number' && !Number.isInteger(n))
const amounts = ({ setup, actions, won }) => [setup.sb, setup.bb, setup.ante, ...setup.antes || [],
  ...setup.seats.map(s => s?.stack), ...actions.map(a => a?.amount), ...Object.values(won || {})]

function inCents({ setup, actions, won, runResults, stats }) {
  const change = (o, keys) => { for (const k of keys) if (o?.[k] != null) o[k] = cents(o[k]) }
  change(setup, ['sb', 'bb', 'ante'])
  if (setup.antes) setup.antes = setup.antes.map(cents)
  for (const seat of setup.seats) change(seat, ['stack'])
  for (const action of actions) change(action, ['amount'])
  change(won, Object.keys(won || {}))
  change(stats, ['bb', 'net', 'pot'])
  // Each half was rounded to whole dollars. Split the exact total again.
  const half = Object.values(won || {}).reduce((sum, n) => sum + n, 0) / 2
  for (const run of runResults || []) {
    const winners = Object.keys(run.won)
    for (const seat of winners) run.won[seat] = Math.round(half / winners.length)
  }
  return { setup, actions, ...(won && { won }), ...(runResults && { runResults }), ...(stats && { stats }) }
}

// The packed row of sessionStore.ts: [name, values, insight, observationKey].
const BB = 5, CENTS = 6, NET = 17, POT = 18, VERSION = 4
function unpack(data) {
  const raw = data[0] === 2 ? inflateRawSync(data.subarray(1)) : Buffer.from(data.subarray(1))
  return JSON.parse(raw.toString('utf8'))
}
function pack(row) {
  const raw = Buffer.from(JSON.stringify(row))
  const deflated = raw.length > 256 && deflateRawSync(raw, { level: 3 })
  return deflated && deflated.length < raw.length ? Buffer.concat([Buffer.from([2]), deflated]) :
    Buffer.concat([Buffer.from([1]), raw])
}

export async function repairUser(tx, userId, write) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
  const replays = await tx.$queryRaw`
    SELECT id, "handId", "createdAt" AS saved, replay FROM "Search"
    WHERE "userId" = ${userId} AND "isReplay" AND replay #> '{setup,cents}' = 'true'
      AND jsonb_typeof(replay #> '{setup,seats}') = 'array' AND jsonb_typeof(replay->'actions') = 'array'`
  const hands = (await tx.$queryRaw`
    SELECT h."handId", h."sessionId", s.upload AS saved, h.data FROM "SessionHand" h
    JOIN "ImportSession" s ON s."userId" = h."userId" AND s.id = h."sessionId" WHERE h."userId" = ${userId}`)
    .map(h => ({ ...h, row: unpack(h.data) })).filter(h => h.row[1][CENTS] === true)

  // An old hand can also hold whole dollars only. It shares the big blind of
  // the other old hands of its session, where a correct one is 100 times larger.
  // After a change from 1/2 to 0.01/0.02 both are 2. Then the date decides.
  const old = new Map()
  const key = r => r.replay.session?.id || r.id
  const mark = (session, bb) => old.set(session, (old.get(session) || new Set()).add(bb))
  for (const r of replays) if (fraction(amounts(r.replay))) mark(key(r), r.replay.setup.bb)
  for (const { sessionId, row: [, v] } of hands) if (fraction([v[BB], v[NET], v[POT]])) mark(sessionId, v[BB])

  let unclear = 0
  const belongs = (session, bb, saved, version) => {
    if (version || !old.get(session)?.has(bb)) return false
    if (saved >= RIGHT) unclear++
    return saved < RIGHT
  }
  // A report has one date for all its hands, so a hand with a replay follows that.
  const known = new Map()
  const fixed = replays.filter(r => {
    const { bb } = r.replay.setup
    const found = fraction(amounts(r.replay)) || belongs(key(r), bb, r.saved, r.replay.importVersion)
    known.set(r.handId + ' ' + bb, found)
    return found
  }).map(r => ({ id: r.id, patch: inCents(r.replay) }))
  const measured = hands.filter(({ handId, sessionId, saved, row: { 1: v, [VERSION]: version } }) =>
    fraction([v[BB], v[NET], v[POT]]) || (known.get(handId + ' ' + v[BB]) ?? belongs(sessionId, v[BB], saved, version)),
  ).map(({ handId, row }) => {
    for (const i of [BB, NET, POT]) row[1][i] = cents(row[1][i])
    return { handId, data: pack(row).toString('hex') }
  })
  for (let i = 0; write && i < Math.max(fixed.length, measured.length); i += 500) {
    await tx.$executeRaw`
      UPDATE "Search" s SET replay = s.replay || r.patch
      FROM jsonb_to_recordset(${JSON.stringify(fixed.slice(i, i + 500))}::jsonb) AS r(id text, patch jsonb)
      WHERE s."userId" = ${userId} AND s.id = r.id`
    await tx.$executeRaw`
      UPDATE "SessionHand" h SET data = decode(r.data, 'hex')
      FROM jsonb_to_recordset(${JSON.stringify(measured.slice(i, i + 500))}::jsonb) AS r("handId" text, data text)
      WHERE h."userId" = ${userId} AND h."handId" = r."handId"`
  }
  return { sessions: old.size, replays: fixed.length, reportHands: measured.length, unclear }
}

export async function repair(db, write) {
  const users = await db.$queryRaw`
    SELECT "userId" AS id FROM "Search" WHERE "isReplay" UNION SELECT "userId" FROM "SessionHand"`
  const total = { users: 0, sessions: 0, replays: 0, reportHands: 0, unclear: 0, skipped: 0 }
  for (const { id } of users) {
    try {
      const found = await db.$transaction(tx => repairUser(tx, id, write), { timeout: 120000 })
      if (found.sessions) total.users++
      for (const k of Object.keys(found)) total[k] += found[k]
    } catch (error) {
      total.skipped++
      console.error('Skipped account', id + ':', error.message)
    }
  }
  return total
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const db = new PrismaClient({ log: [] })
  const write = process.argv.includes('--write')
  try { console.log(write ? 'Repaired' : 'Found', await repair(db, write)) }
  finally { await db.$disconnect() }
}
