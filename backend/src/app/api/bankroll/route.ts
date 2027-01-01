import { isDeepStrictEqual } from 'node:util'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { userGate } from '@/lib/gate'
import { getPlan } from '@/lib/plan'
import { readJsonBody } from '@/lib/body'
import { hasSession } from '@/lib/sessionStore'
import {
  bankrollFull, conflict, LEDGER_BYTES, LEDGER_MAX, LEDGER_PAGE, olderLedger, superseded, validDelete, validKey, validSave, validSession,
} from '@/lib/bankroll'

const json = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store' },
})
const invalid = () => json({ error: 'Invalid bankroll request.' }, 400)
const changed = () => json({ error: conflict }, 409)

export async function GET(request: NextRequest) {
  try {
    const gate = await userGate(request, 'read')
    if (gate.error) return gate.error
    const { userId } = gate
    const params = request.nextUrl.searchParams
    const cursor = params.get('cursor'), key = params.get('key'), session = params.get('session')
    if ((cursor !== null && !validKey(cursor)) || (key !== null && !validKey(key)) ||
        (session !== null && !validSession(session)) || [cursor, key, session].filter(Boolean).length > 1) return invalid()
    const { plan } = await getPlan(userId)
    const rows = await prisma.ledgerEntry.findMany({
      where: { userId, ...(cursor && { key: { gt: cursor } }), ...(key && { key }), ...(session && { sessionId: session }) },
      orderBy: { key: 'asc' }, take: LEDGER_PAGE + 1,
      select: { key: true, sessionId: true, createdAt: true, updatedAt: true, summary: true },
    })
    const records = rows.slice(0, LEDGER_PAGE).map(({ summary, ...rest }) => ({
      ...(summary as object), ...rest, ...(plan === 'free' && { opponents: [] }),
    }))
    return json({ records, plan, nextCursor: rows.length > LEDGER_PAGE ? records[LEDGER_PAGE - 1].key : null })
  } catch (error) {
    console.error('Error loading bankroll:', error)
    return json({ error: 'Could not load your bankroll.' }, 500)
  }
}

export async function POST(request: NextRequest) {
  try {
    const gate = await userGate(request, 'save')
    if (gate.error) return gate.error
    const parsed = await readJsonBody(request, LEDGER_BYTES)
    if (parsed.error) return parsed.error
    if (!validSave(parsed.data)) return invalid()
    const { userId } = gate
    const { version, record } = parsed.data
    const { key, sessionId, ...summary } = record
    const { plan } = await getPlan(userId)
    if (plan === 'free' && summary.opponents.length) {
      return json({ error: 'Saving opponent results requires Pro.', code: 'pro_required' }, 403)
    }
    // Same account lock as session edits, so the link is checked against the latest state.
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
      const prior = await tx.ledgerEntry.findUnique({
        where: { userId_key: { userId, key } }, select: { sessionId: true, summary: true },
      })
      const existing = prior?.summary as typeof summary | undefined
      // A browser that takes a Pro account for Free sends none. Keep the saved results.
      if (existing && (plan === 'free' || !summary.opponents.length)) summary.opponents = existing.opponents
      // The same save again, for example because its answer was lost. A JSON column
      // keeps 16 digits of a number, so compare the minutes in whole milliseconds.
      const inMs = (s: typeof summary) => ({ ...s, minutes: Math.round((s.minutes ?? 0) * 60000) })
      if (existing && prior?.sessionId === sessionId &&
          isDeepStrictEqual(inMs(existing), inMs(summary))) return json({ saved: true })
      // An unchanged link may be stale. A new one needs a session that still exists.
      if (sessionId && sessionId !== prior?.sessionId && !await hasSession(tx, userId, sessionId)) {
        return json({ error: 'This session is no longer in your library.' }, 409)
      }
      // Check the actual export time as well as the database version. A user
      // can re-import a snapshot from before cash-out even on a fresh page.
      if (version === null) {
        if (await tx.ledgerEntry.count({ where: { userId } }) >= LEDGER_MAX) return json({ error: bankrollFull }, 409)
        await tx.ledgerEntry.create({ data: { userId, key, sessionId, summary } })
      } else {
        if (!existing) return changed()
        if (olderLedger(existing, summary)) return json({ error: superseded }, 409)
        const updated = await tx.ledgerEntry.updateMany({
          where: { userId, key, updatedAt: new Date(version) }, data: { sessionId, summary },
        })
        if (!updated.count) return changed()
      }
      return json({ saved: true })
    }, { timeout: 30000 })
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') return changed()
    console.error('Error saving ledger:', error)
    return json({ error: 'Could not save your ledger.' }, 500)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const gate = await userGate(request, 'save')
    if (gate.error) return gate.error
    const parsed = await readJsonBody(request, 512)
    if (parsed.error) return parsed.error
    if (!validDelete(parsed.data)) return invalid()
    const { userId } = gate
    const { key, version } = parsed.data
    const result = await prisma.ledgerEntry.deleteMany({ where: { userId, key, updatedAt: new Date(version) } })
    // An entry that is already gone counts as removed.
    if (!result.count && await prisma.ledgerEntry.findUnique({
      where: { userId_key: { userId, key } }, select: { key: true },
    })) return changed()
    return json({ deleted: true })
  } catch (error) {
    console.error('Error removing ledger:', error)
    return json({ error: 'Could not remove this ledger.' }, 500)
  }
}
