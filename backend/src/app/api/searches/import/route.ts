import { linkReplays } from '@/lib/sessionStore'
import { checkReplaySeats } from '@/lib/playerStore'
import { PlayerError } from '@/lib/players'
import { centFractions, SessionError, staleImport } from '@/lib/sessionData'
import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { readJsonBody, cleanName } from '@/lib/body'
import { checkedReplay, compactImport, invalidHand, newerReading, playedStamp, type HandInput } from '@/lib/handStorage'
import { userGate } from '@/lib/gate'
import { getPlan } from '@/lib/plan'
import { lostRace } from '@/lib/retry'

// Bulk hand-history import. One request per batch instead of one per hand, and
// (userId, handId) is unique, so re-importing a log inserts nothing new.
const MAX_BODY = 1024 * 1024
const MAX_ITEMS = 25
const MAX_SESSION_ITEMS = 100

type Money = { cents?: unknown; sb?: unknown; bb?: unknown; seats?: ({ stack?: unknown } | null)[] }
function outdated({ replay }: HandInput) {
  const setup = (replay as { setup?: Money } | null)?.setup
  return Array.isArray(setup?.seats) && centFractions(setup.cents, [setup.sb, setup.bb, ...setup.seats.map(s => s?.stack)])
}

// A user may upload a historical file again with its ledger. Hydrate only
// absent metadata on a matching deal. Never overwrite flags, notes, saved
// analysis or an existing date, and never use file upload time as play time.
// A replay saved before the user chose a seat also gets the seat and its cards.
async function restoreMetadata(tx: Prisma.TransactionClient, userId: string, rows: Prisma.SearchCreateManyInput[]) {
  const input = rows.filter(row => {
    const replay = row.replay as Prisma.JsonObject | null
    return row.isReplay && row.handId && Array.isArray(replay?.actions) &&
      (row.playedAt || Array.isArray(replay.refs) || typeof replay.hero === 'number')
  }).map(({ handId, replay, playedAt }) => ({ handId, replay, playedAt }))
  if (!input.length) return
  await tx.$executeRaw`
    WITH incoming AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(input)}::jsonb)
        AS h("handId" text, replay jsonb, "playedAt" timestamp)
    )
    UPDATE "Search" s SET "playedAt" = coalesce(s."playedAt", h."playedAt"),
      replay = s.replay ||
        CASE WHEN s."playedAt" IS NULL AND h."playedAt" IS NOT NULL
          THEN jsonb_build_object('playedAt', h.replay->'playedAt') ELSE '{}'::jsonb END ||
        CASE WHEN NOT (s.replay ? 'refs') AND jsonb_typeof(h.replay->'refs') = 'array'
          THEN jsonb_strip_nulls(jsonb_build_object('refs', h.replay->'refs', 'observationKey', h.replay->'observationKey'))
          ELSE '{}'::jsonb END ||
        CASE WHEN jsonb_typeof(s.replay->'hero') IS DISTINCT FROM 'number' AND jsonb_typeof(h.replay->'hero') = 'number'
          THEN jsonb_build_object('hero', h.replay->'hero', 'heroAbsent', false, 'stats', h.replay->'stats',
            'setup', jsonb_set(s.replay->'setup', ARRAY['seats', h.replay->>'hero', 'cards'],
              coalesce(h.replay #> ARRAY['setup', 'seats', h.replay->>'hero', 'cards'], 'null')))
          ELSE '{}'::jsonb END
    FROM incoming h
    WHERE s."userId" = ${userId} AND s."handId" = h."handId" AND s."isReplay"
      AND s.replay->'actions' = h.replay->'actions' AND s.replay->'board' = h.replay->'board'
      AND s.replay #> '{setup,bb}' = h.replay #> '{setup,bb}'
      AND jsonb_array_length(s.replay #> '{setup,seats}') = jsonb_array_length(h.replay #> '{setup,seats}')
      AND ((s."playedAt" IS NULL AND h."playedAt" IS NOT NULL) OR
        (NOT (s.replay ? 'refs') AND jsonb_typeof(h.replay->'refs') = 'array') OR
        (jsonb_typeof(s.replay->'hero') IS DISTINCT FROM 'number' AND jsonb_typeof(h.replay->'hero') = 'number'))`
}

// Importing a file again also corrects replays that an older importer saved.
async function updateReplays(tx: Prisma.TransactionClient, userId: string, rows: Prisma.SearchCreateManyInput[]) {
  const incoming = new Map(rows.map(row => [row.handId, row]))
  const stored = await tx.search.findMany({
    where: { userId, isReplay: true, handId: { in: rows.map(row => row.handId!) } },
    select: { id: true, handId: true, replay: true },
  })
  const updates = stored.flatMap(({ id, handId, replay: old }) => {
    const { players, board, replay } = incoming.get(handId)!
    const reading = newerReading(old, replay)
    return reading ? [{ id, players, board, replay: reading }] : []
  })
  if (updates.length) await tx.$executeRaw`
    UPDATE "Search" s SET players = r.players, board = r.board, replay = (s.replay - 'heroAbsent') || r.replay
    FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS r(id text, players jsonb, board jsonb, replay jsonb)
    WHERE s."userId" = ${userId} AND s.id = r.id`
}

// Explicit saves from a screened session must never evict the user's library.
// Take the same account lock as session edits before reading the library.
// At ReadCommitted the count sees the previous writer's commit after waiting.
// A serializable snapshot can predate that wait and exhaust all three retries.
async function saveSessionRows(userId: string, rows: Prisma.SearchCreateManyInput[], reported: boolean) {
  const handIds = new Set<string>()
  for (const { handId } of rows) {
    if (!handId?.trim() || handId.includes('\0') || handIds.has(handId)) {
      return NextResponse.json({ error: 'Each item needs a unique handId' }, { status: 400 })
    }
    handIds.add(handId)
  }

  const { plan, saveCap: cap } = await getPlan(userId)
  const limit = (used: number) => ({ plan, cap, used, atCap: used >= cap })
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
        await checkReplaySeats(tx, userId, rows.map(row => row.replay))
        const used = await tx.search.count({ where: { userId } })
        if (used > cap) {
          return NextResponse.json({
            code: 'over_cap', error: 'History exceeds your plan. Make space before saving.', limit: limit(used),
          }, { status: 409 })
        }
        const select = { id: true, handId: true }
        const existing = await tx.search.findMany({
          where: { userId, handId: { in: Array.from(handIds) } }, select,
        })
        const ids = new Map(existing.map(row => [row.handId, row.id]))
        const pending = rows.filter(row => !ids.has(row.handId ?? null))
        if (used + pending.length > cap) {
          return NextResponse.json({
            code: 'history_full', error: 'Select fewer hands or make space before saving.', limit: limit(used),
          }, { status: 409 })
        }
        if (existing.length) {
          const known = rows.filter(r => ids.has(r.handId ?? null))
          await updateReplays(tx, userId, known)
          await restoreMetadata(tx, userId, known)
        }
        const inserted = pending.length
          ? await tx.search.createManyAndReturn({ data: await linkReplays(tx, userId, pending, reported), select })
          : []
        const added = new Map(inserted.map(row => [row.handId, row.id]))
        const stored = Array.from(handIds, handId => ({
          handId, id: ids.get(handId) ?? added.get(handId), duplicate: ids.has(handId),
        }))
        return NextResponse.json({
          saved: inserted.length, duplicates: existing.length, dropped: 0, stored, limit: limit(used + inserted.length),
        })
      }, { isolationLevel: 'ReadCommitted', timeout: 30000 })
    } catch (error) {
      if (error instanceof SessionError || error instanceof PlayerError) return NextResponse.json({ error: error.message, code: 'session_conflict' }, { status: error.status })
      // Keep bounded retries for a deadlock or a concurrent legacy import.
      if (!lostRace(error)) throw error
    }
  }
  return NextResponse.json({ error: 'History changed while saving. Please retry.' }, { status: 503 })
}

export async function POST(request: NextRequest) {
  try {
    const who = await userGate(request, 'save')
    if (who.error) return who.error

    const parsed = await readJsonBody(request, MAX_BODY)
    if (parsed.error) return parsed.error
    const { items, preserveExisting = false, reported } = parsed.data ?? {}
    const maxItems = preserveExisting ? MAX_SESSION_ITEMS : MAX_ITEMS
    if (typeof preserveExisting !== 'boolean' || !Array.isArray(items) || items.length === 0 || items.length > maxItems) {
      return NextResponse.json({ error: 'Invalid items' }, { status: 400 })
    }
    for (const it of items) {
      const bad = invalidHand(it)
      if (bad) return NextResponse.json({ error: bad }, { status: 400 })
    }
    if (items.some(outdated)) return NextResponse.json({ error: staleImport }, { status: 400 })

    // Spread timestamps so history keeps the order the hands were played in.
    const base = Date.now() - items.length
    const rows = items.map((it: HandInput, i: number) => compactImport({
      userId: who.userId,
      handId: typeof it.handId === 'string' && it.handId ? it.handId : null,
      name: typeof it.name === 'string' ? cleanName(it.name) : null,
      players: it.players as never,
      board: it.board as never,
      odds: it.odds as never,
      playerNames: (it.playerNames ?? null) as never,
      isReplay: !!it.isReplay,
      replay: checkedReplay(it.replay) as never,
      favorite: !!it.favorite,
      ...playedStamp(it.replay),
      createdAt: new Date(base + i),
      lastAccessedAt: new Date(base + i),
    }))

    if (preserveExisting) return await saveSessionRows(who.userId, rows, reported === true)

    const { plan, saveCap } = await getPlan(who.userId)
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${who.userId} FOR UPDATE`
      // Above the cap means hands from an earlier plan. Refuse the import, never prune them.
      if (plan === 'free' && await tx.search.count({ where: { userId: who.userId } }) > saveCap) {
        return NextResponse.json({ code: 'over_cap', error: 'History exceeds your plan. Export your hands and make space before saving.' }, { status: 409 })
      }

      const inserted = await tx.search.createManyAndReturn({
        data: rows, skipDuplicates: true, select: { id: true },
      })

      // Prune past the cap (LRU): favorites and replays kept first, then most-recently-used.
      const stale = await tx.search.findMany({
        where: { userId: who.userId },
        orderBy: [{ favorite: 'desc' }, { isReplay: 'desc' }, { lastAccessedAt: 'desc' }, { createdAt: 'desc' }],
        skip: saveCap,
        select: { id: true, favorite: true, isReplay: true },
      })
      // Never prune a favorite or a replay that was saved before. Drop as many new hands instead.
      const gone = new Set(stale.filter(row => !row.favorite && !row.isReplay).map(row => row.id))
      for (const { id } of inserted) if (gone.size < stale.length) gone.add(id)
      if (gone.size) {
        await tx.search.deleteMany({ where: { userId: who.userId, id: { in: Array.from(gone) } } })
      }
      const used = await tx.search.count({ where: { userId: who.userId } })
      // A new row can be pruned immediately. Use only the inserted IDs because
      // adjacent imports and autosaves can share exactly the same timestamps.
      const kept = inserted.length ? await tx.search.count({
        where: { userId: who.userId, id: { in: inserted.map(row => row.id) } },
      }) : 0

      return NextResponse.json({
        saved: kept,
        duplicates: items.length - inserted.length,
        dropped: inserted.length - kept,
        limit: { plan, cap: saveCap, used, atCap: used >= saveCap },
      })
    }, { isolationLevel: 'ReadCommitted', timeout: 30000 })
  } catch (error) {
    console.error('Error importing hands:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
