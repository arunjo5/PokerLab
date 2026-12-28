import type { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { prisma } from './prisma'
import { namedHand, profileNames } from './handStorage'
import {
  checkSeats, collision, directoryResponse, editDirectory, observationBudget, observationFull, PAGE_HANDS, PlayerError, seatAssignments,
  forgetReplayIdentity, hiddenSeats, identityPlan, resetPlan, type ObservationInput, type Profile, type ResetPlan,
} from './players'

type Tx = Prisma.TransactionClient
export const playerJson = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store' },
})
export function playerFailure(error: unknown) {
  if (error instanceof PlayerError) return playerJson({ error: error.message, code: error.code, cap: error.cap }, error.status)
  return playerJson({ error: 'Could not update player data. Try again.' }, 500)
}
async function readDirectory(tx: Tx, userId: string) {
  const result = await tx.playerDirectory.findUnique({ where: { userId }, select: { profiles: true } })
  return (result?.profiles ?? []) as Profile[]
}

export async function canonicalRows<T extends { replay?: unknown }>(rows: T[], userId: string) {
  const linked = rows.some(row => Array.isArray((row.replay as {refs?: unknown} | null)?.refs))
  const names = linked ? profileNames(await readDirectory(prisma, userId)) : new Map<string, string>()
  return rows.map(row => namedHand(row, names))
}

// Serialize only changes to one account. This also covers the first insert
// when a directory row does not exist, and concurrent same-seat merges.
async function lockedDirectory(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
  return readDirectory(tx, userId)
}
export async function readPlayers(userId: string, pro: boolean) {
  return directoryResponse(await readDirectory(prisma, userId), pro)
}

export function updatePlayers(userId: string, command: unknown, pro: boolean) {
  return prisma.$transaction(async tx => {
    const current = await lockedDirectory(tx, userId)
    const reset = resetPlan(current, command)
    const profiles = reset?.kept ?? editDirectory(current, command, pro)
    if (reset) await clearOpponentHistory(tx, userId, reset)
    const old = seatAssignments(current)
    // Only a newly combined group can conflict. Check stored tables and
    // manually saved hands without transferring their contents over the wire.
    const merged = profiles.filter(p => p.refs.length > 1 &&
      new Set(p.refs.map(r => old.get(r.ref)?.id || r.ref)).size > 1)
    if (merged.length) {
      const links = merged.flatMap(p => p.refs.map(({ slot, ref }) => ({ slot, ref, profile: p.id })))
      const conflict = await tx.$queryRaw<{ conflict: boolean }[]>`
        WITH links AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb)
          AS l(slot integer, ref text, profile text))
        SELECT EXISTS (
          SELECT 1 FROM "Observation" o, unnest(o.slots) s
          JOIN links ON links.slot = s WHERE o."userId" = ${userId}
          GROUP BY o."handKey", links.profile HAVING count(*) > 1
        ) OR EXISTS (
          SELECT 1 FROM "Search" h, jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(h.replay->'refs') = 'array' THEN h.replay->'refs' ELSE '[]'::jsonb END
          ) WITH ORDINALITY AS s(ref, seat) JOIN links ON links.ref = s.ref WHERE h."userId" = ${userId}
            AND h.replay #>> ARRAY['setup','seats',(s.seat-1)::text,'sittingOut'] IS DISTINCT FROM 'true'
            AND h.replay #> ARRAY['setup','seats',(s.seat-1)::text,'stack'] IS DISTINCT FROM '0'::jsonb
          GROUP BY h.id, links.profile HAVING count(*) > 1
        ) AS conflict`
      if (conflict[0]?.conflict) collision()
    }
    await tx.playerDirectory.upsert({ where: { userId }, create: { userId, profiles }, update: { profiles } })
    return directoryResponse(profiles, pro)
  }, { timeout: 30000 })
}

// Counts are almost always zero or one, so each field normally occupies one
// byte. Marker 255 escapes to a 24-bit value. Never store cards or actions.
export function packCounters(seats: { stats: number[] }[]) {
  const data: number[] = []
  for (const { stats } of seats) {
    data.push(stats.length)
    for (const n of stats) {
      if (n < 255) data.push(n)
      else data.push(255, n >> 16, (n >> 8) & 255, n & 255)
    }
  }
  return Uint8Array.from(data)
}
export function unpackCounters(data: Uint8Array) {
  const counters: number[][] = []
  let i = 0
  while (i < data.length) {
    const stats: number[] = []
    const length = data[i++]
    for (let j = 0; j < length; j++) {
      const n = data[i++]
      stats.push(n === 255 ? data[i++] * 65536 + data[i++] * 256 + data[i++] : n)
    }
    counters.push(stats)
  }
  return counters
}

// Preserve only the historical role for an unlinked personal seat. The
// bettor index still determines whether another player faced the user.
const FORGOTTEN_SELF = -2
const FORGOTTEN_OPPONENT = -1
async function clearSeatCounters(tx: Tx, userId: string, reset: ResetPlan, emptySlot: -1 | -2) {
  if (reset.all) {
    await tx.observation.deleteMany({ where: { userId } })
  } else {
    while (true) {
      const rows = await tx.observation.findMany({
        where: { userId, slots: { hasSome: Array.from(reset.slots) } }, take: PAGE_HANDS,
        select: { handKey: true, slots: true, counters: true },
      })
      if (!rows.length) break
      const updates = rows.map(row => {
        const slots = row.slots.map(s => reset.slots.has(s) ? emptySlot : s)
        const fields = unpackCounters(row.counters).map((stats, i) => ({ stats: slots[i] < 0 ? [] : stats }))
        return { key: Buffer.from(row.handKey).toString('hex'), slots, bytes: Buffer.from(packCounters(fields)).toString('hex') }
      })
      await tx.$executeRaw`
        UPDATE "Observation" o SET slots = r.slots, counters = decode(r.bytes, 'hex')
        FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS r(key text, slots integer[], bytes text)
        WHERE o."userId" = ${userId} AND o."handKey" = decode(r.key, 'hex')`
      if (rows.length < PAGE_HANDS) break
    }
  }
}

export function resetIdentity(userId: string, command: unknown) {
  return prisma.$transaction(async tx => {
    const plan = identityPlan(await lockedDirectory(tx, userId), command)
    // A future import can reuse a deleted directory slot. Detach the old
    // observation first so its counters can never be credited to a new ID.
    await clearSeatCounters(tx, userId, plan, FORGOTTEN_SELF)
    let cursor = ''
    while (true) {
      // Lock matching hands while editing their seat metadata. Leave the
      // action history, flags, favorites and other unrelated fields in place.
      const rows: { id: string; replay: unknown; playerNames: unknown }[] = await tx.$queryRaw`
        SELECT id, "playerNames", (
          SELECT jsonb_object_agg(key, value) FROM jsonb_each(replay)
          WHERE key IN ('refs', 'hiddenOpponents', 'setup', 'stats', 'hero')
        ) AS replay
        FROM "Search" WHERE "userId" = ${userId} AND "isReplay" AND id > ${cursor}
          AND jsonb_typeof(replay->'refs') = 'array' AND replay->'refs' ?| ${Array.from(plan.refs)}::text[]
        ORDER BY id LIMIT ${PAGE_HANDS} FOR UPDATE`
      if (!rows.length) break
      const updates = rows.map(row => forgetReplayIdentity(row, plan))
      await tx.$executeRaw`
        UPDATE "Search" h SET replay = h.replay || r.replay, "playerNames" = coalesce(r."playerNames", h."playerNames")
        FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS r(id text, replay jsonb, "playerNames" jsonb)
        WHERE h."userId" = ${userId} AND h.id = r.id`
      if (rows.length < PAGE_HANDS) break
      cursor = rows[rows.length - 1].id
    }
    await tx.playerDirectory.update({ where: { userId }, data: { profiles: plan.kept } })
  }, { timeout: 30000 })
}

async function clearOpponentHistory(tx: Tx, userId: string, reset: ResetPlan) {
  await clearSeatCounters(tx, userId, reset, FORGOTTEN_OPPONENT)
  // Project only the fields needed for matching. Updates preserve cards,
  // personal results, flags, favorites and the rest of the saved replay.
  type Replay = Parameters<typeof hiddenSeats>[0]
  let cursor = ''
  while (true) {
    const rows: { id: string; replay: Replay }[] = await tx.$queryRaw`
      SELECT id, jsonb_build_object('refs', replay->'refs', 'hiddenOpponents', replay->'hiddenOpponents',
        'setup', jsonb_build_object('seats', replay#>'{setup,seats}')) AS replay
      FROM "Search" WHERE "userId" = ${userId} AND "isReplay" AND id > ${cursor}
        AND (${reset.all} OR replay->'refs' ?| ${Array.from(reset.refs)}::text[])
      ORDER BY id LIMIT ${PAGE_HANDS}`
    const updates = rows.flatMap(({ id, replay }) => {
      const change = hiddenSeats(replay, reset)
      return change ? [{ id, ...change }] : []
    })
    if (updates.length) await tx.$executeRaw`
      UPDATE "Search" h SET replay = jsonb_set(CASE WHEN jsonb_typeof(h.replay#>'{stats,opp}') = 'object'
        THEN jsonb_set(h.replay, '{stats,opp}', CASE WHEN ${reset.all} THEN '{}'::jsonb
          ELSE (h.replay#>'{stats,opp}') - r.labels END)
        ELSE h.replay END, '{hiddenOpponents}', r.hidden)
      FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS r(id text, hidden jsonb, labels text[])
      WHERE h."userId" = ${userId} AND h.id = r.id`
    if (rows.length < PAGE_HANDS) break
    cursor = rows[rows.length - 1].id
  }
}

export function recordHands(userId: string, hands: ObservationInput[]) {
  return prisma.$transaction(async tx => {
    const profiles = await lockedDirectory(tx, userId)
    const assignments = seatAssignments(profiles)
    const data = hands.map(({ handKey, sessionId, playedAt, format, unit, seats }) => {
      checkSeats(seats.map(s => s.ref), assignments)
      return {
        userId, handKey: Buffer.from(handKey, 'hex'), sessionId,
        playedAt: playedAt ? new Date(playedAt) : null, format, unit: unit ?? null,
        slots: seats.map(s => assignments.get(s.ref)!.slot), counters: packCounters(seats),
      }
    })
    // The user row lock also serializes competing imports. Only look up
    // existing keys when this batch could exceed the optional account limit.
    // A duplicate-only retry is valid even if an operator lowered the cap.
    const cap = observationBudget(process.env.POKERLAB_MAX_OBSERVATIONS)
    if (cap !== null) {
      const used = await tx.observation.count({ where: { userId } })
      if (used + data.length > cap) {
        const keys = new Set(hands.map(h => h.handKey))
        const known = await tx.observation.count({
          where: { userId, handKey: { in: data.map(row => row.handKey) } },
        })
        if (keys.size - known > Math.max(0, cap - used)) observationFull(cap)
      }
    }
    const { count: added } = await tx.observation.createMany({ data, skipDuplicates: true })
    if (added < hands.length) {
      const links = hands.map(({ handKey, playedAt, sessionId }) => ({ handKey, playedAt, sessionId }))
      await tx.$executeRaw`
        WITH links AS (
          SELECT decode("handKey", 'hex') AS key, min("playedAt") AS played, array_agg(DISTINCT "sessionId") AS sessions
          FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb) AS h("handKey" text, "playedAt" timestamp, "sessionId" text)
          GROUP BY "handKey"
        )
        UPDATE "Observation" o SET "playedAt" = coalesce(o."playedAt", h.played),
          memberships = ARRAY(SELECT DISTINCT s FROM unnest(o.memberships || h.sessions) s WHERE s <> o."sessionId" ORDER BY s)
        FROM links h WHERE o."userId" = ${userId} AND o."handKey" = h.key
        AND ((o."playedAt" IS NULL AND h.played IS NOT NULL) OR NOT (h.sessions <@ array_append(o.memberships, o."sessionId")))`
    }
    return { added, duplicates: hands.length - added }
  })
}

export async function readObservations(userId: string, pro: boolean, cursor: string | null, sessionId: string | null) {
  const [profiles, rows] = await prisma.$transaction([
    prisma.playerDirectory.findUnique({ where: { userId }, select: { profiles: true } }),
    prisma.observation.findMany({
      where: {
        userId, ...(sessionId && { OR: [{ sessionId }, { memberships: { has: sessionId } }] }),
        ...(cursor && { handKey: { gt: Buffer.from(cursor, 'hex') } }),
      },
      select: { handKey: true, sessionId: true, playedAt: true, format: true, unit: true, slots: true, counters: true },
      orderBy: { handKey: 'asc' }, take: PAGE_HANDS + 1,
    }),
  ], { isolationLevel: 'RepeatableRead' })
  const people = (profiles?.profiles ?? []) as Profile[]
  const view = directoryResponse(people, pro)
  const slots = new Map(people.flatMap((p, i) => p.refs.map(r =>
    [r.slot, { ref: r.ref, allowed: pro || p.isSelf || view.profiles[i].tracked }] as const)))
  const hands = rows.slice(0, PAGE_HANDS).map(({ handKey, slots: indices, counters, ...rest }) => {
    const stats = unpackCounters(counters)
    const seats = indices.map((slot, i) => {
      if (slot === FORGOTTEN_SELF) return { ref: null, stats: [], self: true }
      const player = slots.get(slot)
      return { ref: player?.ref ?? null, stats: player?.allowed ? stats[i] : [] }
    })
    return { ...rest, handKey: Buffer.from(handKey).toString('hex'), seats }
  })
  return { hands, nextCursor: rows.length > PAGE_HANDS ? hands[PAGE_HANDS - 1].handKey : null }
}
