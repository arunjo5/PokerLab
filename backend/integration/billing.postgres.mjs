// The real webhook route and PostgreSQL. Only Stripe's API is replaced.
import { randomUUID } from 'node:crypto'
import Stripe from 'stripe'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { POST as webhook } from '@/app/api/webhooks/stripe/route'

const secret = 'whsec_test'
const mock = vi.hoisted(() => ({ subs: [], slow: null, client: null }))
vi.mock('@/lib/stripe', () => ({ stripe: () => mock.client }))
// the answer is what Stripe had when it was asked, even if it arrives late
async function answer(name, value) {
  const copy = structuredClone(value)
  if (mock.slow === name) {
    mock.slow = null
    await new Promise(resolve => setTimeout(resolve, 400))
  }
  return copy
}
mock.client = {
  webhooks: new Stripe('sk_test_x').webhooks,
  subscriptions: {
    retrieve: id => answer('retrieve', mock.subs.find(s => s.id === id)),
    list: ({ customer }) => answer('list', { data: mock.subs.filter(s => s.customer === customer && s.status !== 'canceled') }),
  },
}
const day = 86400
const now = Math.floor(Date.now() / 1000)
let userId
beforeEach(async () => {
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret)
  mock.subs = []
  mock.slow = null
  userId = randomUUID()
  await prisma.user.create({ data: { id: userId } })
})
afterEach(async () => { await prisma.user.delete({ where: { id: userId } }) })
afterAll(async () => { await prisma.$disconnect() })

function subscribe(interval) {
  const sub = {
    id: 'sub_' + randomUUID(), customer: 'cus_' + userId, status: 'active', metadata: { userId },
    items: { data: [{ current_period_end: now + (interval === 'year' ? 365 : 30) * day, price: { recurring: { interval } } }] },
  }
  mock.subs.push(sub)
  return sub
}
async function send(name, object) {
  const payload = JSON.stringify({ type: 'customer.subscription.' + name, data: { object } })
  const signature = mock.client.webhooks.generateTestHeaderString({ payload, secret })
  const res = await webhook(new Request('http://localhost', { method: 'POST', body: payload, headers: { 'stripe-signature': signature } }))
  expect(res.status).toBe(200)
}
const cancel = sub => { sub.status = 'canceled'; return send('deleted', sub) }
const row = () => prisma.user.findUnique({ where: { id: userId } })

it('keeps Pro through the subscription that still runs when the one on file ends', async () => {
  const year = subscribe('year')
  await send('created', year)
  const month = subscribe('month')
  await send('created', month)
  await cancel(month)
  expect(await row()).toMatchObject({
    plan: 'pro', planInterval: 'year', stripeSubscriptionId: year.id,
    planExpiresAt: new Date((now + 365 * day) * 1000),
  })
  await cancel(year)
  expect(await row()).toMatchObject({
    plan: 'free', planInterval: null, planExpiresAt: null, stripeSubscriptionId: null, stripeCustomerId: 'cus_' + userId,
  })
})

it.each(['retrieve', 'list'])('a cancellation wins over an update whose %s answer arrives later', async name => {
  const sub = subscribe('year')
  await send('created', sub)
  mock.slow = name
  const update = send('updated', sub)
  await new Promise(resolve => setTimeout(resolve, 150))
  await Promise.all([update, cancel(sub)])
  expect(await row()).toMatchObject({ plan: 'free', stripeSubscriptionId: null })
})
