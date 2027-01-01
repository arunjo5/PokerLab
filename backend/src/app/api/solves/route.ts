import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { readJsonBody } from '@/lib/body'
import { limit } from '@/lib/rateLimit'
import { getPlan } from '@/lib/plan'
import { accountChanged, userGate } from '@/lib/gate'
import { normalizeName, validSolveConfig, validSummary } from '@/lib/library'

const select = { id: true, name: true, config: true, summary: true, createdAt: true } as const

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed
    const rl = await limit('read', session.user.id)
    if (!rl.ok) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } })
    }
    const solves = await prisma.savedSolve.findMany({ where: { userId: session.user.id }, orderBy: { createdAt: 'desc' }, select })
    return NextResponse.json({ solves })
  } catch (error) {
    console.error('Error listing solves:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const who = await userGate(request, 'save')
    if (who.error) return who.error
    const parsed = await readJsonBody(request, 16 * 1024)
    if (parsed.error) return parsed.error
    const name = normalizeName(parsed.data?.name)
    if (!name) return NextResponse.json({ error: 'Invalid name' }, { status: 400 })
    const { config, summary } = parsed.data ?? {}
    if (!validSolveConfig(config)) {
      return NextResponse.json({ error: 'This spot can’t be saved. Use up to 8 bet sizes and a pot and stack of up to 1,000,000 bb.' }, { status: 400 })
    }
    if (!validSummary(summary)) return NextResponse.json({ error: 'Invalid summary' }, { status: 400 })

    const { plan, limits } = await getPlan(who.userId)
    // Lock the account, so parallel saves and repeats wait for each other.
    const solve = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${who.userId} FOR UPDATE`
      // A repeated save, for example after a lost answer, returns the solve it already stored.
      const saved = await tx.savedSolve.findFirst({
        where: { userId: who.userId, name, config: { equals: config }, summary: { equals: summary } }, select,
      })
      if (saved) return saved
      const count = await tx.savedSolve.count({ where: { userId: who.userId } })
      if (count >= limits.solves) return null
      return tx.savedSolve.create({ data: { userId: who.userId, name, config, summary }, select })
    }, { isolationLevel: 'ReadCommitted', timeout: 30000 })
    if (!solve) {
      return NextResponse.json(
        { error: `Saved solve limit reached (${limits.solves} on ${plan === 'pro' ? 'Pro' : 'Free'})`, code: 'limit_reached', plan, cap: limits.solves },
        { status: 409 }
      )
    }
    return NextResponse.json({ solve })
  } catch (error) {
    console.error('Error saving solve:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
