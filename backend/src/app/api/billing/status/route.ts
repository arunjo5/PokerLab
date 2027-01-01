import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { syncCustomer } from '@/lib/billing'
import { limit, getClientIp } from '@/lib/rateLimit'
import { getPlan, PLAN_LIMITS } from '@/lib/plan'
import { billingEnabled } from '@/lib/stripe'

export const dynamic = 'force-dynamic'

// anonymous callers only learn whether billing is on; plan details need a session
export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    const userId = session?.user?.id ?? null

    const rl = await limit('read', userId ?? `ip:${getClientIp(request)}`)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }

    const enabled = billingEnabled()
    if (!userId) {
      return NextResponse.json({
        signedIn: false, plan: 'free', interval: null, expiresAt: null, saveCap: PLAN_LIMITS.free.saveCap,
        hasCustomer: false, saved: 0, billingEnabled: enabled, limits: PLAN_LIMITS,
      })
    }
    const [stored, saved] = await Promise.all([getPlan(userId), prisma.search.count({ where: { userId } })])
    let info = stored
    if (enabled && info.plan === 'free' && info.hasCustomer) {
      // still 'pro' on the row means it ran out: renewal webhooks may be lost, so ask stripe
      const lapsed = await prisma.user.findFirst({ where: { id: userId, plan: 'pro' }, select: { stripeCustomerId: true } })
      if (lapsed?.stripeCustomerId) {
        await syncCustomer(lapsed.stripeCustomerId).catch(error => console.error('Error syncing plan:', error))
        info = await getPlan(userId)
      }
    }
    return NextResponse.json({ ...info, saved, billingEnabled: enabled, limits: PLAN_LIMITS })
  } catch (error) {
    console.error('Error fetching billing status:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
