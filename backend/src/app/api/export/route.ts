import { measurements } from '@/lib/sessionStore'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { expandHand, publicHand } from '@/lib/handStorage'
import { userGate } from '@/lib/gate'

const MAX_BYTES = 3_500_000
const headers = { 'Cache-Control': 'private, no-store' }

// next would otherwise try this route during the build and log an error
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const gate = await userGate(request, 'read')
    if (gate.error) return gate.error
    const cursor = request.nextUrl.searchParams.get('cursor')
    if (cursor && (cursor.length > 100 || cursor.includes('\0'))) {
      return NextResponse.json({ error: 'Invalid cursor' }, { status: 400, headers })
    }
    if (request.nextUrl.searchParams.get('reports') === '1') {
      return NextResponse.json(await measurements(gate.userId, null, cursor, true), { headers })
    }
    const pageSize = request.nextUrl.searchParams.get('limit') === '500' ? 500 : 100
    // An ID boundary works even if the last hand of the previous page was
    // deleted during export. An arbitrary cursor never changes the owner.
    const rows = await prisma.search.findMany({
      where: { userId: gate.userId, ...(cursor ? { id: { gt: cursor } } : {}) },
      omit: { userId: true },
      take: pageSize + 1,
      orderBy: { id: 'asc' },
    })
    const hands = []
    let bytes = 0
    for (const stored of rows.slice(0, pageSize)) {
      const row = publicHand(expandHand(stored))
      bytes += Buffer.byteLength(JSON.stringify(row))
      if (bytes > MAX_BYTES && hands.length) break
      hands.push(row)
    }
    const nextCursor = hands.length < rows.length ? hands[hands.length - 1].id : null
    return NextResponse.json({ hands, nextCursor, sessionHistory: true }, { headers })
  } catch (error) {
    console.error('Error exporting hands:', error)
    return NextResponse.json({ error: 'Could not export hand history' }, { status: 500, headers })
  }
}
