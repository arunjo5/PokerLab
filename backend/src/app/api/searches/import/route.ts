import { linkReplays } from '@/lib/sessionStore'
import { SessionError } from '@/lib/sessionData'
import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { readJsonBody, cleanName } from '@/lib/body'
import { compactImport, playedStamp } from '@/lib/handStorage'
import { userGate } from '@/lib/gate'
import { getPlan } from '@/lib/plan'

// Bulk hand-history import. One request per batch instead of one per hand, and
// (userId, handId) is unique, so re-importing a log inserts nothing new.
const MAX_BODY = 1024 * 1024
const MAX_ITEMS = 25
const MAX_SESSION_ITEMS = 100
const MAX_NAME = 200
const MAX_HAND_ID = 100

type Item = {
  handId?: unknown
  name?: unknown
  players?: unknown
  board?: unknown
  odds?: unknown
  playerNames?: unknown
  isReplay?: unknown
  replay?: unknown
  favorite?: unknown
}

function invalid(it: Item): string | null {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return 'Invalid item'
  const { handId, name, players, board, odds, playerNames, replay } = it
  if (handId != null && (typeof handId !== 'string' || !handId || handId.length > MAX_HAND_ID)) return 'Invalid handId'
  const maxSeats = it.isReplay === true ? 10 : 9
  if (!Array.isArray(players) || players.length > maxSeats) return 'Invalid players'
  if (!Array.isArray(board) || board.length > 5) return 'Invalid board'
  if (typeof odds !== 'object' || odds === null || Array.isArray(odds)) return 'Invalid odds'
  if (name != null && (typeof name !== 'string' || name.length > MAX_NAME)) return 'Invalid name'
  if (
    playerNames != null &&
    (!Array.isArray(playerNames) ||
      playerNames.length > maxSeats ||
      playerNames.some((n: unknown) => n != null && (typeof n !== 'string' || n.length > 100)))
  ) {
    return 'Invalid playerNames'
  }
  if (
    JSON.stringify(players).length > 16384 ||
    JSON.stringify(board).length > 2048 ||
    JSON.stringify(odds).length > 16384 ||
    (replay != null && JSON.stringify(replay).length > 49152)
  ) {
    return 'Field too large'
  }
  return null
}

// A user may upload a historical file again with its ledger. Hydrate only
// absent metadata on a matching deal. Never overwrite flags, notes, saved
// analysis or an existing date, and never use file upload time as play time.
async function restoreMetadata(tx: Prisma.TransactionClient, userId: string, rows: Prisma.SearchCreateManyInput[]) {
  const input = rows.filter(row => {
    const replay = row.replay as Prisma.JsonObject | null
    return row.isReplay && row.handId && Array.isArray(replay?.actions) &&
      (row.playedAt || Array.isArray(replay.refs))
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
          ELSE '{}'::jsonb END
    FROM incoming h
    WHERE s."userId" = ${userId} AND s."handId" = h."handId" AND s."isReplay"
      AND s.replay->'actions' = h.replay->'actions' AND s.replay->'board' = h.replay->'board'
      AND s.replay #> '{setup,bb}' = h.replay #> '{setup,bb}'
      AND jsonb_array_length(s.replay #> '{setup,seats}') = jsonb_array_length(h.replay #> '{setup,seats}')
      AND ((s."playedAt" IS NULL AND h."playedAt" IS NOT NULL) OR
        (NOT (s.replay ? 'refs') AND jsonb_typeof(h.replay->'refs') = 'array'))`
}

// Explicit saves from a screened session must never evict the user's library.
// Count and insert in one serializable transaction so concurrent batches can't
// both claim the last space. Recheck duplicates and capacity on each retry.
async function saveSessionRows(userId: string, rows: Prisma.SearchCreateManyInput[]) {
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
        if (existing.length) await restoreMetadata(tx, userId, rows.filter(r => ids.has(r.handId ?? null)))
        const inserted = pending.length
          ? await tx.search.createManyAndReturn({ data: await linkReplays(tx, userId, pending), select })
          : []
        const added = new Map(inserted.map(row => [row.handId, row.id]))
        const stored = Array.from(handIds, handId => ({
          handId, id: ids.get(handId) ?? added.get(handId), duplicate: ids.has(handId),
        }))
        return NextResponse.json({
          saved: inserted.length, duplicates: existing.length, dropped: 0, stored, limit: limit(used + inserted.length),
        })
      }, { isolationLevel: 'Serializable' })
    } catch (error) {
      if (error instanceof SessionError) return NextResponse.json({ error: error.message, code: 'session_conflict' }, { status: error.status })
      // A competing insert can surface as a serialization or unique-key conflict.
      const code = (error as { code?: string })?.code
      if (code !== 'P2034' && code !== 'P2002') throw error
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
    const { items, preserveExisting = false } = parsed.data ?? {}
    const maxItems = preserveExisting ? MAX_SESSION_ITEMS : MAX_ITEMS
    if (typeof preserveExisting !== 'boolean' || !Array.isArray(items) || items.length === 0 || items.length > maxItems) {
      return NextResponse.json({ error: 'Invalid items' }, { status: 400 })
    }
    for (const it of items) {
      const bad = invalid(it)
      if (bad) return NextResponse.json({ error: bad }, { status: 400 })
    }

    // Spread timestamps so history keeps the order the hands were played in.
    const base = Date.now() - items.length
    const rows = items.map((it: Item, i: number) => compactImport({
      userId: who.userId,
      handId: typeof it.handId === 'string' && it.handId ? it.handId : null,
      name: typeof it.name === 'string' ? cleanName(it.name) : null,
      players: it.players as never,
      board: it.board as never,
      odds: it.odds as never,
      playerNames: (it.playerNames ?? null) as never,
      isReplay: !!it.isReplay,
      replay: (it.replay ?? null) as never,
      favorite: !!it.favorite,
      ...playedStamp(it.replay),
      createdAt: new Date(base + i),
      lastAccessedAt: new Date(base + i),
    }))

    if (preserveExisting) return await saveSessionRows(who.userId, rows)

    const { plan, saveCap, hasCustomer } = await getPlan(who.userId)
    // A downgrade must never let the next auto-save prune the entire Pro archive.
    if (plan === 'free' && hasCustomer && await prisma.search.count({ where: { userId: who.userId } }) > saveCap) {
      return NextResponse.json({ code: 'over_cap', error: 'History exceeds your plan. Export your hands and make space before saving.' }, { status: 409 })
    }

    const inserted = await prisma.search.createManyAndReturn({
      data: rows, skipDuplicates: true, select: { id: true },
    })

    // prune past the cap (LRU): favorites first, then most-recently-used
    const stale = await prisma.search.findMany({
      where: { userId: who.userId },
      orderBy: [{ favorite: 'desc' }, { lastAccessedAt: 'desc' }, { createdAt: 'desc' }],
      skip: saveCap,
      select: { id: true },
    })
    if (stale.length) {
      await prisma.search.deleteMany({ where: { userId: who.userId, id: { in: stale.map((s) => s.id) } } })
    }
    const used = await prisma.search.count({ where: { userId: who.userId } })
    // A new row can be pruned immediately. Use only the inserted IDs because
    // adjacent imports and autosaves can share exactly the same timestamps.
    const kept = inserted.length ? await prisma.search.count({
      where: { userId: who.userId, id: { in: inserted.map(row => row.id) } },
    }) : 0

    return NextResponse.json({
      saved: kept,
      duplicates: items.length - inserted.length,
      dropped: inserted.length - kept,
      limit: { plan, cap: saveCap, used, atCap: used >= saveCap },
    })
  } catch (error) {
    console.error('Error importing hands:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
