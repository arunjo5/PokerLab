import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { validSession } from '@/lib/bankroll'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { prisma } from '@/lib/prisma'
import { SESSION_BYTES, SessionError, sessionRequest, validDeal } from '@/lib/sessionData'
import { imported } from '@/lib/sessionSql'
import { editSession, listSessions, measurements, storeBatch, unpack } from '@/lib/sessionStore'

const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
function failure(e: unknown) {
  if (e instanceof SessionError) return json({ error: e.message }, e.status)
  console.error('Session history error:', e)
  return json({ error: 'Could not access session history. Please retry.' }, 500)
}

export async function GET(request: NextRequest) {
  try {
    const who = await userGate(request, 'read')
    if (who.error) return who.error
    const params = request.nextUrl.searchParams
    const id = params.get('session'), cursor = params.get('cursor')
    if ((id != null && !validSession(id)) || (cursor != null && !validDeal(cursor))) {
      return json({ error: 'Invalid session filter.' }, 400)
    }
    return json(params.get('list') === '1' ? await listSessions(who.userId) : await measurements(who.userId, id, cursor))
  } catch (error) {
    return failure(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const who = await userGate(request, 'save')
    if (who.error) return who.error
    const parsed = await readJsonBody(request, SESSION_BYTES)
    if (parsed.error) return parsed.error
    const operation = sessionRequest(parsed.data)
    if (operation.op === 'check') {
      // Do not fetch the replay merely to determine if a deal is in the
      // library. The save dialog needs only the name, the per-seat flags and the importer number.
      const stored = operation.handIds.length ? await prisma.$queryRaw<Array<{
        id: string; handId: string; hero: number | null; label: string | null; importVersion: number | null
        reviewFlags: Prisma.JsonObject | null; flaggedAt: Prisma.JsonObject | null
      }>>`
        SELECT id, "handId", replay->'hero' AS hero, replay #>> '{session,label}' AS label, replay->'importVersion' AS "importVersion",
          replay->'reviewFlags' AS "reviewFlags", replay->'flaggedAt' AS "flaggedAt"
        FROM "Search" WHERE "userId" = ${who.userId} AND "handId" IN (${Prisma.join(operation.handIds)})` : []
      // Saving joins every session that shares a deal with the file and keeps
      // the name of the earliest report, so that one comes first. Another part
      // of the same game can share none. The ID of its session finds it.
      const sessions = operation.handIds.length ? await prisma.$queryRaw<{ id: string; label: string | null; legacy: boolean; handIds: string[]; data: Uint8Array[] | null }[]>`
        SELECT id, max(label) AS label, bool_and(legacy) AS legacy, array_agg(DISTINCT "handId") AS "handIds",
          array_agg(data) FILTER (WHERE NOT legacy) AS data FROM (
          SELECT s.id, s.label, false AS legacy, s."importedAt", h."handId", h.data FROM "SessionHand" h
          JOIN "ImportSession" s ON s."userId" = h."userId" AND s.id = h."sessionId"
          WHERE h."userId" = ${who.userId} AND h."handId" IN (${Prisma.join(operation.handIds)},
            (SELECT min("handId") FROM "SessionHand" WHERE "userId" = ${who.userId} AND "sessionId" = ${operation.id ?? null}))
          UNION ALL SELECT replay #>> '{session,id}', replay #>> '{session,label}', true, NULL, "handId", NULL FROM "Search"
          WHERE "userId" = ${who.userId} AND ${imported} AND "handId" IN (${Prisma.join(operation.handIds)})
            AND replay #>> '{session,id}' IS NOT NULL
        ) found GROUP BY id ORDER BY min("importedAt")` : []
      return json({ existing: stored.map(row => row.handId), stored: stored.map(({ id, handId, hero, label, importVersion, reviewFlags, flaggedAt }) => ({
        id, handId, hero, ...(label && { label }), importVersion: importVersion ?? 0, ...(reviewFlags && { reviewFlags }), ...(flaggedAt && { flaggedAt }),
      })), sessions: sessions.map(({ data, ...session }) => {
        // Dollars are stored without a sign, also if nobody chose them.
        const currency = data?.map(hand => unpack(hand).stats.currency).find(Boolean)
        return currency ? { ...session, currency } : session
      }) })
    }
    return json(operation.op === 'save' ? await storeBatch(who.userId, operation) : await editSession(who.userId, operation))
  } catch (error) {
    return failure(error)
  }
}
