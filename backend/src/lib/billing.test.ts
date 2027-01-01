import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Stripe from 'stripe'

const h = vi.hoisted(() => ({ list: vi.fn(), lock: vi.fn() }))
vi.mock('@/lib/stripe', () => ({ stripe: () => ({ subscriptions: { list: h.list } }) }))
vi.mock('@/lib/prisma', () => {
  const user = { findUnique: vi.fn(), update: vi.fn() }
  return { prisma: { user, $transaction: (run: (tx: unknown) => unknown) => run({ user, $queryRaw: h.lock }) } }
})

import { syncSubscription } from '@/lib/billing'
import { prisma } from '@/lib/prisma'

const findUnique = prisma.user.findUnique as ReturnType<typeof vi.fn>
const update = prisma.user.update as ReturnType<typeof vi.fn>

const PERIOD_END = 1_800_000_000 // unix seconds
const ITEM = { current_period_end: PERIOD_END, price: { recurring: { interval: 'month' } } }

function sub(over: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: 'sub_1',
    status: 'active',
    customer: 'cus_1',
    metadata: {},
    items: { data: [ITEM] },
    ...over,
  } as unknown as Stripe.Subscription
}

// what stripe lists for the customer is the subscription itself unless a test says otherwise
function sync(s: Stripe.Subscription, hint?: string, listed = [s]) {
  h.list.mockResolvedValue({ data: listed })
  return syncSubscription(s, hint)
}

type Row = { id: string }

// the source tries stripeCustomerId first, then the id hint; route each where-clause separately
function rows({ byCustomer = null, byId = null }: { byCustomer?: Row | null; byId?: Row | null }) {
  findUnique.mockImplementation(async ({ where }: { where: { stripeCustomerId?: string; id?: string } }) =>
    where.stripeCustomerId !== undefined ? byCustomer : byId
  )
}

const data = () => update.mock.calls[0][0].data

beforeEach(() => {
  vi.clearAllMocks()
  h.lock.mockResolvedValue([{ stripeCustomerId: null }])
  rows({})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('syncSubscription user lookup', () => {
  it('finds the user by stripeCustomerId', async () => {
    rows({ byCustomer: { id: 'u1' } })
    expect(await sync(sub())).toEqual({ userId: 'u1', plan: 'pro' })
    expect(findUnique).toHaveBeenCalledTimes(1)
    expect(findUnique.mock.calls[0][0].where).toEqual({ stripeCustomerId: 'cus_1' })
  })

  it('unwraps an expanded customer object', async () => {
    rows({ byCustomer: { id: 'u1' } })
    await sync(sub({ customer: { id: 'cus_9' } }))
    expect(findUnique.mock.calls[0][0].where).toEqual({ stripeCustomerId: 'cus_9' })
  })

  it('falls back to the hint when no row carries the customer id yet', async () => {
    rows({ byCustomer: null, byId: { id: 'u2' } })
    expect(await sync(sub(), 'u2')).toEqual({ userId: 'u2', plan: 'pro' })
    expect(findUnique).toHaveBeenCalledTimes(2)
    expect(findUnique.mock.calls[1][0].where).toEqual({ id: 'u2' })
  })

  it('uses metadata.userId when no hint is passed', async () => {
    rows({ byId: { id: 'u3' } })
    await sync(sub({ metadata: { userId: 'u3' } }))
    expect(findUnique.mock.calls[1][0].where).toEqual({ id: 'u3' })
  })

  it('prefers the explicit hint over metadata.userId', async () => {
    rows({ byId: { id: 'u4' } })
    await sync(sub({ metadata: { userId: 'u3' } }), 'u4')
    expect(findUnique.mock.calls[1][0].where).toEqual({ id: 'u4' })
  })

  it('skips the hint lookup when there is no hint', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await sync(sub())).toBeNull()
    expect(findUnique).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  it('returns null and warns when neither lookup matches', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await sync(sub(), 'nobody')).toBeNull()
    expect(update).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('stripe: no user for customer', 'cus_1')
  })
})

describe('syncSubscription active statuses', () => {
  beforeEach(() => rows({ byCustomer: { id: 'u1' } }))

  it('writes the full pro row', async () => {
    await sync(sub())
    expect(update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: {
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        plan: 'pro',
        planInterval: 'month',
        planExpiresAt: new Date(PERIOD_END * 1000),
      },
    })
  })

  it.each(['active', 'trialing', 'past_due'])('keeps %s on pro', async (status) => {
    expect(await sync(sub({ status }))).toEqual({ userId: 'u1', plan: 'pro' })
    expect(data()).toMatchObject({ plan: 'pro', planExpiresAt: new Date(PERIOD_END * 1000) })
  })

  it.each(['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused'])(
    'drops %s to free',
    async (status) => {
      expect(await sync(sub({ status }))).toEqual({ userId: 'u1', plan: 'free' })
      expect(data()).toEqual({
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: null,
        plan: 'free',
        planInterval: null,
        planExpiresAt: null,
      })
    }
  )
})

describe('syncSubscription interval', () => {
  beforeEach(() => rows({ byCustomer: { id: 'u1' } }))

  it.each([
    ['month', 'month'],
    ['year', 'year'],
  ])('mirrors the %s interval', async (interval, expected) => {
    await sync(sub({ items: { data: [{ ...ITEM, price: { recurring: { interval } } }] } }))
    expect(data().planInterval).toBe(expected)
  })

  // the portal sets only cancel_at in flexible billing mode, and both fields in classic mode
  it.each([false, true])('nulls the interval once a cancellation is booked (cancel_at_period_end %s)', async (cancel_at_period_end) => {
    await sync(sub({ cancel_at: PERIOD_END, cancel_at_period_end }))
    expect(data()).toMatchObject({ plan: 'pro', planInterval: null, planExpiresAt: new Date(PERIOD_END * 1000) })
  })

  it('nulls an interval that is neither month nor year', async () => {
    await sync(sub({ items: { data: [{ ...ITEM, price: { recurring: { interval: 'week' } } }] } }))
    expect(data().planInterval).toBeNull()
  })

  it('nulls the interval when price or items are missing', async () => {
    await sync(sub({ items: { data: [{ current_period_end: PERIOD_END }] } }))
    expect(data().planInterval).toBeNull()
    update.mockClear()
    await sync(sub({ items: undefined }))
    expect(data().planInterval).toBeNull()
  })
})

describe('syncSubscription period end', () => {
  beforeEach(() => rows({ byCustomer: { id: 'u1' } }))

  it('prefers the item period over the subscription-level one', async () => {
    await sync(sub({ current_period_end: 1_700_000_000 }))
    expect(data().planExpiresAt).toEqual(new Date(PERIOD_END * 1000))
  })

  it('falls back to the subscription-level period on older payloads', async () => {
    await sync(
      sub({ items: { data: [{ price: { recurring: { interval: 'year' } } }] }, current_period_end: 1_700_000_000 })
    )
    expect(data().planExpiresAt).toEqual(new Date(1_700_000_000 * 1000))
  })

  it('nulls the expiry when neither level carries a period', async () => {
    await sync(sub({ items: { data: [{ price: { recurring: { interval: 'year' } } }] } }))
    expect(data().planExpiresAt).toBeNull()
  })

  it('ignores a non-numeric period', async () => {
    await sync(sub({ items: { data: [{ ...ITEM, current_period_end: '1800000000' }] } }))
    expect(data().planExpiresAt).toBeNull()
  })
})

describe('syncSubscription with several subscriptions', () => {
  const ended = { status: 'canceled' }
  const year = sub({ id: 'sub_year', items: { data: [{ current_period_end: PERIOD_END + 1000, price: { recurring: { interval: 'year' } } }] } })
  beforeEach(() => rows({ byCustomer: { id: 'u1' } }))

  it('keeps pro through the one that still runs when another ends', async () => {
    expect(await sync(sub(ended), undefined, [year])).toEqual({ userId: 'u1', plan: 'pro' })
    expect(data()).toEqual({
      stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_year', plan: 'pro',
      planInterval: 'year', planExpiresAt: new Date((PERIOD_END + 1000) * 1000),
    })
  })

  it('stores the one that lasts longest', async () => {
    await sync(sub(), undefined, [sub(), year])
    expect(data().stripeSubscriptionId).toBe('sub_year')
  })

  it('goes by the one that renews, not by a cancelled one that lasts longer', async () => {
    await sync(sub(), undefined, [{ ...year, cancel_at: PERIOD_END + 1000 }, sub()])
    expect(data()).toMatchObject({ stripeSubscriptionId: 'sub_1', planInterval: 'month' })
  })

  it('drops to free when nothing runs any more', async () => {
    expect(await sync(sub(ended), undefined, [])).toEqual({ userId: 'u1', plan: 'free' })
    expect(data()).toMatchObject({ plan: 'free', stripeSubscriptionId: null, planExpiresAt: null })
  })

  it('looks at the stored customer before dropping to free', async () => {
    rows({ byId: { id: 'u1' } })
    h.lock.mockResolvedValue([{ stripeCustomerId: 'cus_now' }])
    h.list.mockImplementation(async ({ customer }: { customer: string }) => ({ data: customer === 'cus_now' ? [year] : [] }))
    await syncSubscription(sub({ ...ended, customer: 'cus_old' }), 'u1')
    expect(data()).toMatchObject({ stripeCustomerId: 'cus_now', stripeSubscriptionId: 'sub_year', plan: 'pro' })
  })

  it('treats a customer deleted at stripe as having no subscription', async () => {
    h.list.mockRejectedValue(Object.assign(new Error('No such customer'), { code: 'resource_missing' }))
    expect(await syncSubscription(sub(ended))).toEqual({ userId: 'u1', plan: 'free' })
  })

  it('writes nothing when stripe cannot be asked', async () => {
    h.list.mockRejectedValue(new Error('stripe down'))
    await expect(syncSubscription(sub(ended))).rejects.toThrow('stripe down')
    expect(update).not.toHaveBeenCalled()
  })

  it('gives up after eight seconds without an answer, because other saves wait for the lock', async () => {
    // the real client on a silent connection
    const { subscriptions } = new Stripe('sk_test_x', { telemetry: false, httpClient: Stripe.createFetchHttpClient(
      (_: string, { signal }: any) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    ) })
    h.list.mockImplementation(subscriptions.list.bind(subscriptions))
    vi.useFakeTimers()
    const failed = vi.fn()
    syncSubscription(sub()).catch(failed)
    await vi.advanceTimersByTimeAsync(8000)
    expect(failed).toHaveBeenCalled()
    vi.useRealTimers()
  })
})
