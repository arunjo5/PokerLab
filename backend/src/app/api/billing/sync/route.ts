import { NextRequest, NextResponse } from 'next/server'
import { syncCustomer } from '@/lib/billing'
import { userGate } from '@/lib/gate'
import { effectivePlan } from '@/lib/plan'
import { prisma } from '@/lib/prisma'

// the page asks for this on the way back from checkout, because the webhook can be late
export async function POST(request: NextRequest) {
  try {
    const who = await userGate(request, 'billing')
    if (who.error) return who.error
    if (!process.env.STRIPE_SECRET_KEY) {
      return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 })
    }
    const user = await prisma.user.findUnique({
      where: { id: who.userId }, select: { plan: true, planExpiresAt: true, stripeCustomerId: true },
    })
    if (user?.stripeCustomerId && effectivePlan(user) !== 'pro') await syncCustomer(user.stripeCustomerId)
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Error syncing plan:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
