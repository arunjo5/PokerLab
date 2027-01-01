import { imported, sessionKey } from '@/lib/sessionSql'
import { staleReview } from '@/lib/sessionData'
import { canonicalRows } from '@/lib/playerStore'
import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { FREE_PICKS } from '@/lib/training'
import { dated } from '@/lib/handStorage'
import { getPlan } from '@/lib/plan'
import { prisma } from '@/lib/prisma'

const MAX_BYTES = 3_500_000
const headers = { 'Cache-Control': 'private, no-store' }
const identifier = /^[a-zA-Z0-9_-]{1,100}$/
const legacySession = /^day:\d{4}-\d\d-\d\d$/

type Session = { id: string; label: string | null; playedAt: Date | null; latest: Date; hands: number }
type Hand = { id: string; handId: string | null; name: string | null; createdAt: Date; playedAt: Date | null; favorite: boolean; replay: Prisma.JsonObject }

// Review returns the original imports without derived statistics.
export async function GET(request: NextRequest) {
  try {
    const who = await userGate(request, 'read')
    if (who.error) return who.error
    const params = request.nextUrl.searchParams
    const pageSize = params.get('limit') === '500' ? 500 : 100
    const cursor = params.get('cursor')
    const session = params.get('session')
    if ((cursor && !identifier.test(cursor)) || (session && !identifier.test(session) && !legacySession.test(session))) {
      return NextResponse.json({ error: 'Invalid review filter' }, { status: 400, headers })
    }
    const { plan } = await getPlan(who.userId)
    const previewLimit = plan === 'pro' ? null : FREE_PICKS
    if (params.get('sessions') === '1') {
      const rows = await prisma.$queryRaw<Session[]>`
        SELECT ${sessionKey} AS id, max(left(replay #>> '{session,label}', 200)) AS label,
          min("playedAt") AS "playedAt", max("createdAt") AS latest, count(*)::int AS hands
        FROM "Search" WHERE "userId" = ${who.userId} AND ${imported}
        GROUP BY 1 ORDER BY min("playedAt") DESC NULLS LAST, latest DESC, 1 DESC`
      const sessions = rows.map(({ id, label, playedAt, latest, hands }) => ({
        id, label, at: playedAt, playedAt, importedAt: latest, hands,
      }))
      return NextResponse.json({ sessions, previewLimit, sessionHistory: true }, { headers })
    }

    // Choose the page first. Only its replays are rewritten without their stats.
    // An import can fill in a play date between two pages, so page by columns that never change.
    const rows = await prisma.$queryRaw<Hand[]>`
      SELECT id, "handId", name, "createdAt", "playedAt", favorite, replay - 'stats' - 'opp' AS replay
      FROM (SELECT * FROM "Search" WHERE "userId" = ${who.userId} AND ${imported}
        ${session ? Prisma.sql`AND ${sessionKey} = ${session}` : Prisma.empty}
        ${cursor ? Prisma.sql`AND ("createdAt", id) < (
          SELECT "createdAt", id FROM "Search" WHERE id = ${cursor} AND "userId" = ${who.userId}
            AND ${imported} ${session ? Prisma.sql`AND ${sessionKey} = ${session}` : Prisma.empty}
        )` : Prisma.empty}
        ORDER BY "createdAt" DESC, id DESC LIMIT ${pageSize + 1}) page
      ORDER BY "createdAt" DESC, id DESC`

    // A concurrent archive/deletion must not look like a complete review.
    if (cursor && !rows.length) {
      const boundary = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Search" WHERE id = ${cursor} AND "userId" = ${who.userId}
          AND ${imported} ${session ? Prisma.sql`AND ${sessionKey} = ${session}` : Prisma.empty}`
      if (!boundary.length) return NextResponse.json({ error: staleReview }, { status: 409, headers })
    }
    const hands = []
    let bytes = 0
    for (const record of await canonicalRows(rows.slice(0, pageSize), who.userId)) {
      const row = dated(record)
      bytes += Buffer.byteLength(JSON.stringify(row))
      if (bytes > MAX_BYTES && hands.length) break
      hands.push(row)
    }
    const nextCursor = hands.length < rows.length ? hands[hands.length - 1].id : null
    return NextResponse.json({ hands, nextCursor, previewLimit, sessionHistory: true }, { headers })
  } catch (error) {
    console.error('Error loading session review:', error)
    return NextResponse.json({ error: 'Could not load session review' }, { status: 500, headers })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const who = await userGate(request, 'save')
    if (who.error) return who.error
    const parsed = await readJsonBody(request, 1024)
    if (parsed.error) return parsed.error
    const { id, hero, flagged } = parsed.data ?? {}
    if (typeof id !== 'string' || !identifier.test(id) || !Number.isInteger(hero) ||
        hero < 0 || hero > 9 || typeof flagged !== 'boolean') {
      return NextResponse.json({ error: 'Invalid review flag' }, { status: 400, headers })
    }

    // Update only this seat in the current database value. Concurrent flags,
    // stats backfills and library favorites must survive a review edit.
    const seat = String(hero)
    const patch = JSON.stringify(flagged ? { [seat]: true } : {})
    const stamp = JSON.stringify(flagged ? { [seat]: new Date().toISOString() } : {})
    const updated = await prisma.$executeRaw`
      UPDATE "Search" SET replay = jsonb_set(jsonb_set(replay, '{reviewFlags}',
        (CASE WHEN jsonb_typeof(replay->'reviewFlags') = 'object'
          THEN replay->'reviewFlags' ELSE '{}'::jsonb END - ${seat}::text) || ${patch}::jsonb, true),
        '{flaggedAt}', (CASE WHEN jsonb_typeof(replay->'flaggedAt') = 'object'
          THEN replay->'flaggedAt' ELSE '{}'::jsonb END - ${seat}::text) || ${stamp}::jsonb, true)
      WHERE id = ${id} AND "userId" = ${who.userId} AND ${imported}
        AND jsonb_typeof(replay #> '{setup,seats}') = 'array'
        AND jsonb_typeof(replay #> ARRAY['setup','seats',${seat}::text]) = 'object'`
    if (!updated) return NextResponse.json({ error: 'Hand or seat not found' }, { status: 404, headers })
    return NextResponse.json({ id, hero, flagged }, { headers })
  } catch (error) {
    console.error('Error updating review flag:', error)
    return NextResponse.json({ error: 'Could not update review flag' }, { status: 500, headers })
  }
}
