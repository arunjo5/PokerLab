import { canonicalRows, checkReplaySeats } from '@/lib/playerStore'
import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { readJsonBody, cleanName, jsonLength } from '@/lib/body'
import { accountChanged } from '@/lib/gate'
import { limit } from '@/lib/rateLimit'
import { checkedReplay, dated, expandHand, pageCursor, playedStamp, readCursor, ROW_ID, slimRow } from '@/lib/handStorage'
import { getPlan } from '@/lib/plan'
import { validHand } from '@/lib/library'
import { PlayerError } from '@/lib/players'
import { staleReview } from '@/lib/sessionData'

// Per-user row cap comes from the plan. Over it, only unstarred calculator hands get pruned.
const MAX_BODY = 100 * 1024 // legit saves are a few KB
const MAX_NAME = 200

export async function POST(request: NextRequest) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = session.user.id

    const rl = await limit('save', userId)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Saving too fast. Slow down a moment.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }

    const parsed = await readJsonBody(request, MAX_BODY)
    if (parsed.error) return parsed.error
    // a beacon can't send headers, so auto-saves carry the account in the body
    const changed = accountChanged(request, userId, parsed.data?.account)
    if (changed) return changed
    const { plan, saveCap } = await getPlan(userId)
    const { id, name, players, board, odds, playerNames, scenario, isReplay, replay, favorite } = parsed.data

    if (!players || !board || !odds) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }
    const maxSeats = isReplay === true ? 10 : 9
    if (!Array.isArray(players) || players.length > maxSeats) {
      return NextResponse.json({ error: 'Invalid players' }, { status: 400 })
    }
    if (!Array.isArray(board) || board.length > 5) {
      return NextResponse.json({ error: 'Invalid board' }, { status: 400 })
    }
    if (name != null && (typeof name !== 'string' || name.length > MAX_NAME)) {
      return NextResponse.json({ error: 'Invalid name' }, { status: 400 })
    }
    if (id != null && (typeof id !== 'string' || !ROW_ID.test(id))) {
      return NextResponse.json({ error: 'Invalid id' }, { status: 400 })
    }
    if (scenario != null && typeof scenario !== 'string') {
      return NextResponse.json({ error: 'Invalid scenario' }, { status: 400 })
    }
    if (typeof odds !== 'object' || odds === null || Array.isArray(odds)) {
      return NextResponse.json({ error: 'Invalid odds' }, { status: 400 })
    }
    if (
      playerNames != null &&
      (!Array.isArray(playerNames) ||
        playerNames.length > maxSeats ||
        playerNames.some((n: any) => n != null && (typeof n !== 'string' || n.length > 100)))
    ) {
      return NextResponse.json({ error: 'Invalid playerNames' }, { status: 400 })
    }
    if (
      jsonLength(players) > 16384 ||
      jsonLength(board) > 2048 ||
      jsonLength(odds) > 16384 ||
      (replay != null && jsonLength(replay) > 49152) ||
      (scenario != null && scenario.length > 16384)
    ) {
      return NextResponse.json({ error: 'Field too large' }, { status: 400 })
    }
    if (!validHand({ players, board, odds, replay })) {
      return NextResponse.json({ error: 'Invalid hand' }, { status: 400 })
    }

    // Take the account lock so another save's row is never counted before it is pruned.
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
      // Above the cap means hands from an earlier plan. Refuse the save, never prune them.
      if (plan === 'free' && await tx.search.count({ where: { userId } }) > saveCap) {
        return NextResponse.json({ code: 'over_cap', error: 'History exceeds your plan. Export your hands and make space before saving.' }, { status: 409 })
      }

      await checkReplaySeats(tx, userId, [replay])

      const now = new Date()
      const data = {
        name: name != null ? cleanName(name) : null,
        players: players as any,
        board: board as any,
        odds: odds as any,
        playerNames: (playerNames ?? null) as any,
        scenario: scenario ?? null,
        isReplay: !!isReplay,
        replay: checkedReplay(replay) as any,
        ...playedStamp(replay),
        favorite: !!favorite,
        createdAt: now,
        lastAccessedAt: now,
        userId,
      }
      // The app gives a hand an ID, so saving it again updates its row instead of adding one.
      // An autosave leaves a starred row alone and adds a new one.
      const search = !id ? await tx.search.create({ data }) : await tx.search.upsert({
        where: { id, userId, isReplay: data.isReplay, ...(!favorite && { favorite: false }) },
        create: { ...data, id },
        update: { ...data, name: data.name || undefined, createdAt: undefined },
      }).catch(error => {
        if (error?.code !== 'P2025') throw error
        return tx.search.create({ data })
      })

      // Prune past the cap (LRU): favorites and replays kept first, then most-recently-used.
      // An updated row takes no new space.
      const stale = search.createdAt < now ? [] : await tx.search.findMany({
        where: { userId },
        orderBy: [{ favorite: 'desc' }, { isReplay: 'desc' }, { lastAccessedAt: 'desc' }, { createdAt: 'desc' }],
        skip: saveCap,
        select: { id: true, favorite: true, isReplay: true },
      })
      // Never prune a favorite or a replay. If one would have to go, turn the new hand away.
      if (stale.some(row => row.favorite || row.isReplay || row.id === search.id)) {
        await tx.search.deleteMany({ where: { userId, id: search.id } })
        return NextResponse.json({ code: 'history_full', error: 'Your library is full. Delete hands or archive a session to make space.' }, { status: 409 })
      }
      if (stale.length) {
        // One of them may have been starred since the scan.
        await tx.search.deleteMany({ where: { userId, favorite: false, id: { in: stale.map((s) => s.id) } } })
      }
      const used = await tx.search.count({ where: { userId } })
      return NextResponse.json({ search, limit: { plan, cap: saveCap, used, atCap: used >= saveCap } })
    }, { isolationLevel: 'ReadCommitted', timeout: 30000 })
  } catch (error) {
    if (error instanceof PlayerError) return NextResponse.json({ error: error.message, code: 'session_conflict' }, { status: error.status })
    console.error('Error creating search:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const PAGE_DEFAULT = 60
const PAGE_MAX = 200
const listSelect = {
  id: true, name: true, favorite: true, isReplay: true, createdAt: true, playedAt: true, lastAccessedAt: true,
  board: true, odds: true, playerNames: true, scenario: true, players: true, replay: true,
} as const
const columns = Prisma.raw(Object.keys(listSelect).map(name => `"${name}"`).join(', '))
// The date a row shows: when it was played or, if unknown, saved.
const shown = Prisma.sql`coalesce("playedAt", "createdAt")`

// newest first, keyset-paginated; ?starred=1 narrows to favorites
export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed
    const userId = session.user.id

    const rl = await limit('read', userId)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }

    const params = request?.url ? new URL(request.url).searchParams : new URLSearchParams()
    const limitParam = Number(params.get('limit'))
    const take = Number.isFinite(limitParam) && limitParam >= 1 ? Math.min(Math.floor(limitParam), PAGE_MAX) : PAGE_DEFAULT
    const cursor = params.get('cursor')
    if (cursor?.includes('\0')) return NextResponse.json({ error: 'Invalid cursor' }, { status: 400 })
    const starred = params.get('starred') === '1'

    // Tabs opened before the last release still send only the ID.
    const last = cursor ? readCursor(cursor) ?? await prisma.search.findFirst({
      where: { userId, id: cursor }, select: { id: true, createdAt: true, playedAt: true },
    }) : null
    if (cursor && !last) return NextResponse.json({ error: staleReview }, { status: 409 })
    // Dates go in as text. A Date parameter would shift by the database's time zone.
    const older = last ? Prisma.sql`AND (${shown}, "createdAt", id) < (${(last.playedAt ?? last.createdAt).toISOString()}::timestamp,
      ${last.createdAt.toISOString()}::timestamp, ${last.id})` : Prisma.empty
    const rows = await prisma.$queryRaw<Prisma.SearchGetPayload<{ select: typeof listSelect }>[]>`
      SELECT ${columns} FROM "Search" WHERE "userId" = ${userId} ${starred ? Prisma.sql`AND favorite` : Prisma.empty} ${older}
      ORDER BY ${shown} DESC, "createdAt" DESC, id DESC LIMIT ${take + 1}`
    const page = await canonicalRows(rows.slice(0, take), userId)
    const nextCursor = rows.length > take ? pageCursor(page[page.length - 1]) : null

    return NextResponse.json({ searches: page.map(row => slimRow(dated(expandHand(row)))), nextCursor })
  } catch (error) {
    console.error('Error fetching searches:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// clear everything that isn't a favorite
export async function DELETE(request: NextRequest) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed
    const rl = await limit('save', session.user.id)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }
    const userId = session.user.id
    const [, res] = await prisma.$transaction([
      prisma.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`,
      prisma.search.deleteMany({ where: { userId, favorite: false } }),
    ])
    return NextResponse.json({ deleted: res.count })
  } catch (error) {
    console.error('Error clearing searches:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
