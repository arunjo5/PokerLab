import type Stripe from 'stripe'
import { prisma } from '@/lib/prisma'
import { stripe } from '@/lib/stripe'

// past_due stays on pro: stripe retries the card and sends deleted if it gives up
// (a dashboard setting, see setup.md)
export const ACTIVE = new Set(['active', 'trialing', 'past_due'])

// newer api versions keep the period on the item, older ones on the subscription
function periodEnd(sub: Stripe.Subscription): Date | null {
  const item = sub.items?.data?.[0] as { current_period_end?: number } | undefined
  const end = item?.current_period_end ?? (sub as unknown as { current_period_end?: number }).current_period_end
  return typeof end === 'number' ? new Date(end * 1000) : null
}

// null once a cancellation is booked: stripe won't charge again
function interval(sub: Stripe.Subscription): 'month' | 'year' | null {
  if (sub.cancel_at) return null
  const i = sub.items?.data?.[0]?.price?.recurring?.interval
  return i === 'month' ? 'month' : i === 'year' ? 'year' : null
}

// for stripe calls while the user's row is locked, when other saves of the account wait.
// by itself the sdk would try three times, for 80 seconds each
export const ONE_TRY = { timeout: 8000, maxNetworkRetries: 0 }

// the running subscription to go by: one that still renews, then the one that lasts longest.
// a customer deleted at stripe has none
async function liveSubscription(customer: string) {
  const list = await stripe().subscriptions.list({ customer, limit: 100 }, ONE_TRY)
    .catch(error => { if (error?.code !== 'resource_missing') throw error })
  return list?.data.filter(sub => ACTIVE.has(sub.status))
    .sort((a, b) => Number(!!a.cancel_at) - Number(!!b.cancel_at) || Number(periodEnd(b)) - Number(periodEnd(a)))[0]
}

// store what stripe has for a customer on its user. userId is the checkout hint,
// used until the customer id is stored on the row.
export async function syncCustomer(customerId: string, userId?: string | null) {
  const select = { id: true }
  const user =
    (await prisma.user.findUnique({ where: { stripeCustomerId: customerId }, select })) ??
    (userId ? await prisma.user.findUnique({ where: { id: userId }, select }) : null)
  if (!user) {
    console.warn('stripe: no user for customer', customerId)
    return null
  }
  return prisma.$transaction(async tx => {
    // lock first, ask stripe second: a slower webhook can't store an older answer.
    // other saves of the account wait meanwhile
    const [{ stripeCustomerId: stored }] = await tx.$queryRaw<{ stripeCustomerId: string | null }[]>`
      SELECT "stripeCustomerId" FROM "User" WHERE id = ${user.id} FOR NO KEY UPDATE`
    let customer = customerId
    let live = await liveSubscription(customer)
    if (!live && stored && stored !== customer) {
      customer = stored
      live = await liveSubscription(customer)
    }
    const plan = live ? ('pro' as const) : ('free' as const)
    await tx.user.update({
      where: { id: user.id },
      data: {
        stripeCustomerId: customer,
        stripeSubscriptionId: live?.id ?? null,
        plan,
        planInterval: live ? interval(live) : null,
        planExpiresAt: live ? periodEnd(live) : null,
      },
    })
    return { userId: user.id, plan }
  }, { maxWait: 15000, timeout: 30000 })
}

export function syncSubscription(sub: Stripe.Subscription, userId?: string | null) {
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id
  return syncCustomer(customer, userId || sub.metadata?.userId)
}
