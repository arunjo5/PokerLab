import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { userGate } from '@/lib/gate'
import { getPlan } from '@/lib/plan'
import { readJsonBody } from '@/lib/body'
import {
  conflict, LEDGER_BYTES, LEDGER_PAGE, olderLedger, superseded, validDelete, validKey, validSave, validSession,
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
  } catch {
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
    // Check the actual export time as well as the database version. A user
    // can re-import a snapshot from before cash-out even on a fresh page.
    if (version === null) {
      await prisma.ledgerEntry.create({ data: { userId, key, sessionId, summary } })
    } else {
      const prior = await prisma.ledgerEntry.findUnique({
        where: { userId_key: { userId, key } }, select: { summary: true },
      })
      if (!prior) return changed()
      const existing = prior.summary as typeof summary
      if (olderLedger(existing, summary)) return json({ error: superseded }, 409)
      if (plan === 'free') summary.opponents = existing.opponents
      const updated = await prisma.ledgerEntry.updateMany({
        where: { userId, key, updatedAt: new Date(version) }, data: { sessionId, summary },
      })
      if (!updated.count) return changed()
    }
    return json({ saved: true })
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') return changed()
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
    const { key, version } = parsed.data
    const result = await prisma.ledgerEntry.deleteMany({
      where: { userId: gate.userId, key, updatedAt: new Date(version) },
    })
    return result.count ? json({ deleted: true }) : changed()
  } catch {
    return json({ error: 'Could not remove this ledger.' }, 500)
  }
}
