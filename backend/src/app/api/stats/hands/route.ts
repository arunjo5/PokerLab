import { staleReview } from '@/lib/sessionData'
import { canonicalRows } from '@/lib/playerStore'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { accountChanged } from '@/lib/gate'
import { limit } from '@/lib/rateLimit'
import { previewHero } from '@/lib/handStorage'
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
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed
    const userId = session.user.id
    const rl = await limit('read', userId)
    if (!rl.ok) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } })
    }
    const { plan } = await getPlan(userId)

    const params = request?.url ? new URL(request.url).searchParams : null
    const cursor = params?.get('cursor')
    if (cursor?.includes('\0')) return NextResponse.json({ error: 'Invalid cursor' }, { status: 400 })
    const pageSize = params?.get('limit') === '500' ? 500 : 100
    // Favorites from the replayer aren't results. They have no hand ID and
    // App.jsx names them "Replay". Early imports have no hand ID either.
    const where = {
      userId, isReplay: true,
      OR: [{ handId: { not: null } }, { name: null }, { name: { not: { startsWith: 'Replay' } } }],
    }
    const rows = await prisma.search.findMany({
      where,
      // Prisma sends no LIMIT when it pages by a nullable date. The browser sorts by play date.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: pageSize + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, handId: true, name: true, createdAt: true, playedAt: true, replay: true },
    })
    if (cursor && !rows.length && !await prisma.search.findFirst({ where: { ...where, id: cursor }, select: { id: true } })) {
      return NextResponse.json({ error: staleReview }, { status: 409 })
    }
    const page = await canonicalRows(rows.slice(0, pageSize), userId)
    const saved = new Map(rows.map(r => [r.id, r.replay]))
    const hands = []
    let bytes = 0
    for (const r of page) {
      const rep = r.replay && typeof r.replay === 'object' && !Array.isArray(r.replay) ? (r.replay as Record<string, unknown>) : null
      // Imports before 17 December 2026 saved statistics for a guessed seat
      // when the owner was unknown. Never count another player's result.
      const unknown = !!rep && previewHero(rep).hero === null
      const stats = !unknown && rep?.stats && typeof rep.stats === 'object' ? (rep.stats as Record<string, unknown>) : null
      const current = unknown || (!!stats && typeof stats.v === 'number' && stats.v >= STATS_VERSION)
      // The new counters are stored by seat name, so send the saved names.
      const source = rep && (saved.get(r.id) as Record<string, unknown>)
      const hand = {
        id: r.id, handId: r.handId,
        name: r.name,
        ...(plan === 'pro' && validRef(rep?.observationKey) && { observationKey: rep.observationKey }),
        createdAt: r.createdAt, importedAt: r.createdAt, playedAt: r.playedAt ?? null,
        session: rep && rep.session && typeof rep.session === 'object' ? rep.session : null,
        stats: plan === 'pro' || !stats ? stats : Object.fromEntries(
          ['v', 'hero', 'pos', 'players', 'format', 'vpip', 'pfr', 'tb', 'tbOpp', 'flop', 'bb', 'net', 'cents', 'currency']
            .map(k => [k, stats[k]])),
        replay: current ? undefined : plan === 'pro' || !source ? source :
          Object.fromEntries(Object.entries(source).filter(([k]) => !['stats', 'opp'].includes(k))),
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
