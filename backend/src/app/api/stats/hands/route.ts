import { staleReview } from '@/lib/sessionData'
import { canonicalRows } from '@/lib/playerStore'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'
import { newestPlayed } from '@/lib/handStorage'
import { validRef } from '@/lib/players'
import { getPlan } from '@/lib/plan'
import { STATS_VERSION } from '@/lib/stats'

export const dynamic = 'force-dynamic'

// imported hands for the stats page: stored stats when current, plus the full replay
// when a row still needs analysing (missing or older stats; the client backfills)
export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const userId = session.user.id
    const rl = await limit('read', userId)
    if (!rl.ok) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } })
    }
    const { plan } = await getPlan(userId)

    const params = request?.url ? new URL(request.url).searchParams : null
    const cursor = params?.get('cursor')
    const pageSize = params?.get('limit') === '500' ? 500 : 100
    const rows = await prisma.search.findMany({
      where: { userId, isReplay: true },
      orderBy: newestPlayed,
      take: pageSize + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, handId: true, name: true, createdAt: true, playedAt: true, replay: true },
    })
    if (cursor && !rows.length && !await prisma.search.findFirst({ where: { userId, id: cursor, isReplay: true }, select: { id: true } })) {
      return NextResponse.json({ error: staleReview }, { status: 409 })
    }
    const page = await canonicalRows(rows.slice(0, pageSize), userId)
    const hands = []
    let bytes = 0
    for (const r of page) {
      const rep = r.replay && typeof r.replay === 'object' && !Array.isArray(r.replay) ? (r.replay as Record<string, unknown>) : null
      const stats = rep && rep.stats && typeof rep.stats === 'object' ? (rep.stats as Record<string, unknown>) : null
      const current = !!stats && typeof stats.v === 'number' && stats.v >= STATS_VERSION
      const hand = {
        id: r.id, handId: r.handId,
        name: r.name,
        ...(plan === 'pro' && validRef(rep?.observationKey) && { observationKey: rep.observationKey }),
        createdAt: r.createdAt, importedAt: r.createdAt, playedAt: r.playedAt ?? null,
        session: rep && rep.session && typeof rep.session === 'object' ? rep.session : null,
        stats: plan === 'pro' || !stats ? stats : Object.fromEntries(
          ['v', 'hero', 'players', 'format', 'vpip', 'pfr', 'tb', 'tbOpp', 'bb', 'net', 'cents', 'currency']
            .map(k => [k, stats[k]])),
        replay: current ? undefined : plan === 'pro' || !rep ? rep :
          Object.fromEntries(Object.entries(rep).filter(([k]) => !['stats', 'opp'].includes(k))),
      }
      bytes += Buffer.byteLength(JSON.stringify(hand))
      if (bytes > 3_500_000 && hands.length) break
      hands.push(hand)
    }
    return NextResponse.json({ sessionHistory: true, hands, nextCursor: rows.length > hands.length ? hands[hands.length - 1].id : null })
  } catch (error) {
    console.error('Error listing stats hands:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
