import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: vi.fn() } } }))
vi.mock('@/lib/rateLimit', () => ({ limit: vi.fn() }))
vi.mock('@/lib/billing', () => ({ syncCustomer: vi.fn() }))

import { POST } from '@/app/api/billing/sync/route'
import { auth } from '@/auth'
import { syncCustomer } from '@/lib/billing'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'

const asMock = (f: unknown) => f as ReturnType<typeof vi.fn>
const post = (headers = {}) => POST(new Request('http://localhost', { method: 'POST', headers }) as never)
const free = { plan: 'free', planExpiresAt: null, stripeCustomerId: 'cus_1' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x')
  asMock(auth).mockResolvedValue({ user: { id: 'user1' } })
  asMock(limit).mockResolvedValue({ ok: true, retryAfter: 0 })
  asMock(prisma.user.findUnique).mockResolvedValue(free)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('sync POST', () => {
  it('asks stripe about the customer of the signed-in account', async () => {
    expect((await post()).status).toBe(200)
    expect(asMock(prisma.user.findUnique).mock.calls[0][0].where).toEqual({ id: 'user1' })
    expect(syncCustomer).toHaveBeenCalledWith('cus_1')
    expect(limit).toHaveBeenCalledWith('billing', 'user1')
  })

  it('asks again for a plan that ran out', async () => {
    asMock(prisma.user.findUnique).mockResolvedValue({ ...free, plan: 'pro', planExpiresAt: new Date(0) })
    await post()
    expect(syncCustomer).toHaveBeenCalledTimes(1)
  })

  it('leaves pro accounts and accounts without a customer alone', async () => {
    for (const row of [{ ...free, plan: 'pro' }, { ...free, stripeCustomerId: null }, null]) {
      asMock(prisma.user.findUnique).mockResolvedValue(row)
      expect((await post()).status).toBe(200)
    }
    expect(syncCustomer).not.toHaveBeenCalled()
  })

  it('refuses cross-site, signed-out, rate-limited and unconfigured requests', async () => {
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    asMock(auth).mockResolvedValueOnce(null)
    expect((await post()).status).toBe(401)
    asMock(limit).mockResolvedValueOnce({ ok: false, retryAfter: 9 })
    expect((await post()).status).toBe(429)
    vi.stubEnv('STRIPE_SECRET_KEY', undefined)
    expect((await post()).status).toBe(503)
    expect(syncCustomer).not.toHaveBeenCalled()
  })

  it('500 when stripe fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    asMock(syncCustomer).mockRejectedValue(new Error('stripe down'))
    expect((await post()).status).toBe(500)
  })
})
