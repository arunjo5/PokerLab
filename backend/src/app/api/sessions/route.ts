import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { validSession } from '@/lib/bankroll'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { prisma } from '@/lib/prisma'
import { SESSION_BYTES, SessionError, sessionRequest, validDeal } from '@/lib/sessionData'
import { editSession, listSessions, measurements, storeBatch } from '@/lib/sessionStore'

const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
const failure = (e: unknown) => e instanceof SessionError ? json({ error: e.message }, e.status) :
  json({ error: 'Could not access session history. Please retry.' }, 500)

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
      // library. Only these per-seat flags are needed to restore selection.
      const stored = operation.handIds.length ? await prisma.$queryRaw<Array<{
        id: string; handId: string; reviewFlags: Prisma.JsonObject | null; flaggedAt: Prisma.JsonObject | null
      }>>`
        SELECT id, "handId", replay->'reviewFlags' AS "reviewFlags", replay->'flaggedAt' AS "flaggedAt"
        FROM "Search" WHERE "userId" = ${who.userId} AND "handId" IN (${Prisma.join(operation.handIds)})` : []
      return json({ existing: stored.map(row => row.handId), stored: stored.map(({ id, handId, reviewFlags, flaggedAt }) => ({
        id, handId, ...(reviewFlags && { reviewFlags }), ...(flaggedAt && { flaggedAt }),
      })) })
    }
    return json(operation.op === 'save' ? await storeBatch(who.userId, operation) : await editSession(who.userId, operation))
  } catch (error) {
    return failure(error)
  }
}
