// The real checkout route and PostgreSQL. Only Stripe's API is replaced.
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { POST as checkout } from '@/app/api/billing/checkout/route'
import { GET as status } from '@/app/api/billing/status/route'
import { POST as sync } from '@/app/api/billing/sync/route'
import { POST as saveHand } from '@/app/api/searches/route'

const mock = vi.hoisted(() => ({ userId: '', wait: 20, customers: [], deleted: null, pages: [], subs: [] }))
vi.mock('@/auth', () => ({ auth: () => ({ user: { id: mock.userId } }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))
vi.mock('@/lib/stripe', () => {
  const later = async (run, customer) => {
    await new Promise(resolve => setTimeout(resolve, mock.wait))
    if (customer && customer === mock.deleted) throw Object.assign(new Error('No such customer'), { code: 'resource_missing', param: 'customer' })
    return run()
  }
  const client = {
    customers: { create: () => later(() => {
      mock.customers.push('cus_' + randomUUID())
      return { id: mock.customers.at(-1) }
    }) },
    checkout: { sessions: {
      create: page => later(() => {
        const id = 'cs_' + randomUUID()
        mock.pages.push({ id, url: 'https://stripe.test/' + id, status: 'open', ...page })
        return mock.pages.at(-1)
      }, page.customer),
      list: ({ customer, status }) => later(() => ({ data: mock.pages.filter(p => p.customer === customer && p.status === status) }), customer),
      expire: id => later(() => { mock.pages.find(p => p.id === id).status = 'expired' }),
    } },
    subscriptions: { list: ({ customer }) => later(() => ({ data: mock.subs.filter(s => s.customer === customer) }), customer) },
  }
  return { stripe: () => client, billingEnabled: () => true, priceId: interval => interval, appUrl: () => 'http://localhost' }
})

const day = 86400
const now = Math.floor(Date.now() / 1000)
beforeEach(async () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x')
  Object.assign(mock, { userId: randomUUID(), wait: 20, customers: [], deleted: null, pages: [], subs: [] })
  await prisma.user.create({ data: { id: mock.userId } })
})
afterEach(async () => { await prisma.user.delete({ where: { id: mock.userId } }) })
afterAll(async () => { await prisma.$disconnect() })

const buy = async interval => (await checkout(new NextRequest('http://localhost', {
  method: 'POST', body: JSON.stringify({ interval }),
}))).status
// the customer pays on Stripe's page and no webhook arrives
function pay(page) {
  if (!page.customer) mock.customers.push(page.customer = 'cus_' + randomUUID())
  page.status = 'complete'
  mock.subs.push({
    id: 'sub_' + randomUUID(), customer: page.customer, status: 'active', metadata: page.subscription_data.metadata,
    items: { data: [{ current_period_end: now + 365 * day, price: { recurring: { interval: 'year' } } }] },
  })
}
const open = () => mock.pages.filter(p => p.status === 'open')
const row = () => prisma.user.findUnique({ where: { id: mock.userId } })

it('does not sell a second subscription before the first webhook', async () => {
  expect(await buy('year')).toBe(200)
  pay(open()[0])
  expect(await buy('year')).toBe(409)
  expect(open()).toHaveLength(0)
  expect(await row()).toMatchObject({
    plan: 'pro', planInterval: 'year', stripeCustomerId: mock.customers[0], stripeSubscriptionId: mock.subs[0].id,
  })
})

it('leaves one page to pay on after checkouts in two tabs', async () => {
  expect(await buy('year')).toBe(200)
  expect(await buy('month')).toBe(200)
  expect(mock.customers).toHaveLength(1)
  expect(open().map(p => p.line_items[0].price)).toEqual(['month'])
})

it('leaves one page and one customer after checkouts at the same moment', async () => {
  expect(await Promise.all([buy('year'), buy('month'), buy('year')])).toEqual([200, 200, 200])
  expect(open()).toHaveLength(1)
  expect(new Set(mock.pages.map(p => p.customer))).toEqual(new Set([(await row()).stripeCustomerId]))
})

it('puts one new customer in place of one that was deleted in Stripe', async () => {
  mock.deleted = 'cus_' + mock.userId
  await prisma.user.update({ where: { id: mock.userId }, data: { stripeCustomerId: mock.deleted } })
  expect(await Promise.all([buy('year'), buy('month')])).toEqual([200, 200])
  const { stripeCustomerId } = await row()
  expect(mock.customers).toContain(stripeCustomerId)
  expect(open().map(p => p.customer)).toEqual([stripeCustomerId])
})

it('stores a hand that is saved while Stripe answers', async () => {
  mock.wait = 300
  const checkout = buy('year')
  await vi.waitFor(async () => expect((await row()).stripeCustomerId).toBeTruthy())
  const save = saveHand(new NextRequest('http://localhost', {
    method: 'POST', body: JSON.stringify({ players: [null, null], board: [], odds: {} }),
  }))
  expect([(await save).status, await checkout]).toEqual([200, 200])
  expect(await prisma.search.count({ where: { userId: mock.userId } })).toBe(1)
})

it('renews the row instead of selling again when renewals were missed', async () => {
  await prisma.user.update({
    where: { id: mock.userId },
    data: { plan: 'pro', planInterval: 'year', planExpiresAt: new Date((now - 4 * day) * 1000), stripeCustomerId: 'cus_' + mock.userId },
  })
  pay({ customer: 'cus_' + mock.userId, subscription_data: { metadata: {} } })
  expect(await buy('year')).toBe(409)
  expect(await row()).toMatchObject({ plan: 'pro', planExpiresAt: new Date((now + 365 * day) * 1000) })
})

const plan = async () => (await status(new NextRequest('http://localhost'))).json()

it('turns Pro on without a webhook when the page asks after paying', async () => {
  await buy('year')
  pay(open()[0])
  expect(await plan()).toMatchObject({ plan: 'free' })
  expect((await sync(new NextRequest('http://localhost', { method: 'POST' }))).status).toBe(200)
  expect(await plan()).toMatchObject({ plan: 'pro', interval: 'year', hasCustomer: true })
})

it('renews a plan that ran out while Stripe still charges for it, and ends one that is over', async () => {
  const data = { plan: 'pro', planInterval: 'month', planExpiresAt: new Date((now - 4 * day) * 1000), stripeCustomerId: 'cus_' + mock.userId }
  await prisma.user.update({ where: { id: mock.userId }, data })
  pay({ customer: 'cus_' + mock.userId, subscription_data: { metadata: {} } })
  expect(await plan()).toMatchObject({ plan: 'pro', interval: 'year' })
  mock.subs = []
  await prisma.user.update({ where: { id: mock.userId }, data })
  expect(await plan()).toMatchObject({ plan: 'free' })
  expect(await row()).toMatchObject({ plan: 'free', planExpiresAt: null })
})
