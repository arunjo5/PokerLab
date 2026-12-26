import { canonicalRows } from '@/lib/playerStore'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'
import { newestPlayed } from '@/lib/handStorage'
import { validRef } from '@/lib/players'
import { getPlan } from '@/lib/plan'
import { STATS_VERSION } from '@/lib/stats'

const PAGE = 100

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

    const cursor = request?.url ? new URL(request.url).searchParams.get('cursor') : null
    const rows = await prisma.search.findMany({
      where: { userId, isReplay: true },
      orderBy: newestPlayed,
      take: PAGE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, name: true, createdAt: true, playedAt: true, replay: true },
    })
    const page = await canonicalRows(rows.slice(0, PAGE), userId)
    const hands = page.map((r) => {
      const rep = r.replay && typeof r.replay === 'object' && !Array.isArray(r.replay) ? (r.replay as Record<string, unknown>) : null
      const stats = rep && rep.stats && typeof rep.stats === 'object' ? (rep.stats as Record<string, unknown>) : null
      const current = !!stats && typeof stats.v === 'number' && stats.v >= STATS_VERSION
      return {
        id: r.id,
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
    })
    return NextResponse.json({ hands, nextCursor: rows.length > PAGE ? page[page.length - 1].id : null })
  } catch (error) {
    console.error('Error listing stats hands:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
