import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { readJsonBody } from '@/lib/body'
import { accountChanged } from '@/lib/gate'
import { limit } from '@/lib/rateLimit'
import { ACTIVE, ONE_TRY, syncSubscription } from '@/lib/billing'
import { effectivePlan } from '@/lib/plan'
import { stripe, priceId, billingEnabled, appUrl } from '@/lib/stripe'

export async function POST(request: NextRequest) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed
    const userId = session.user.id

    const rl = await limit('billing', userId)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }
    if (!billingEnabled()) {
      return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 })
    }

    const parsed = await readJsonBody(request, 1024)
    if (parsed.error) return parsed.error
    const interval = parsed.data?.interval === 'month' ? 'month' : 'year'

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, plan: true, planExpiresAt: true, stripeCustomerId: true },
    })
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (effectivePlan(user) === 'pro') {
      return NextResponse.json({ error: 'Already on Pro' }, { status: 409 })
    }

    // one customer per account, stored before paying, so a payment can be found when
    // its webhook is late. the email column holds a username for password accounts
    const newCustomer = async () => {
      const email = user.email?.includes('@') ? user.email : undefined
      const { id } = await stripe().customers.create({ email, metadata: { userId } })
      // a click in another tab may have stored one first; that one stays
      await prisma.user.updateMany({ where: { id: userId, stripeCustomerId: user.stripeCustomerId }, data: { stripeCustomerId: id } })
    }
    if (!user.stripeCustomerId) await newCustomer()

    // the plan above is our copy and can be behind, so ask stripe before selling.
    // the lock makes a second checkout of this account wait for the first
    const base = appUrl(request)
    const start = () => prisma.$transaction(async tx => {
      // slow answers add up, and the calls together must end before the transaction does
      const until = Date.now() + 20000
      const soon = () => ({ ...ONE_TRY, timeout: Math.max(1000, Math.min(ONE_TRY.timeout, until - Date.now())) })
      const [{ stripeCustomerId: customer }] = await tx.$queryRaw<{ stripeCustomerId: string }[]>`
        SELECT "stripeCustomerId" FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`
      // close older checkout pages first. a page that was just paid refuses, and its
      // subscription is in the list below
      const open = await stripe().checkout.sessions.list({ customer, status: 'open', limit: 100 }, soon())
      for (const page of open.data) {
        await stripe().checkout.sessions.expire(page.id, {}, soon())
          .catch(e => { if (e?.type !== 'StripeInvalidRequestError') throw e })
      }
      const subs = await stripe().subscriptions.list({ customer, limit: 100 }, soon())
      const live = subs.data.find(sub => ACTIVE.has(sub.status))
      if (live) return { live, url: null }

      const checkout = await stripe().checkout.sessions.create({
        mode: 'subscription',
        customer,
        line_items: [{ price: priceId(interval)!, quantity: 1 }],
        success_url: `${base}/?billing=success`,
        cancel_url: `${base}/?billing=cancel`,
        client_reference_id: userId,
        metadata: { userId },
        subscription_data: { metadata: { userId } },
        allow_promotion_codes: true,
      }, soon())
      return { live, url: checkout.url }
    }, { timeout: 30000 })
    const { live, url } = await start().catch(async e => {
      // deleted in stripe: replace the customer and start over
      if (e?.code !== 'resource_missing' || e.param !== 'customer') throw e
      await newCustomer()
      return start()
    })
    if (live) {
      await syncSubscription(live, userId)
      return NextResponse.json({ error: 'Already on Pro' }, { status: 409 })
    }
    if (!url) {
      return NextResponse.json({ error: 'Could not start checkout' }, { status: 500 })
    }
    return NextResponse.json({ url })
  } catch (error) {
    console.error('Error creating checkout session:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
