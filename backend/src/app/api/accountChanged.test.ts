import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ auth: vi.fn(), limit: vi.fn(), touched: vi.fn() }))
vi.mock('@/auth', () => ({ auth: mock.auth }))
vi.mock('@/lib/rateLimit', () => ({ limit: mock.limit, getClientIp: () => '1.2.3.4' }))
// any query fails the test
vi.mock('@/lib/prisma', () => ({ prisma: new Proxy({}, { get: (_, key) => mock.touched(key) }) }))

import * as searches from '@/app/api/searches/route'
import * as search from '@/app/api/searches/[id]/route'
import * as share from '@/app/api/share/route'
import * as shared from '@/app/api/share/[code]/route'
import * as ranges from '@/app/api/ranges/route'
import * as solves from '@/app/api/solves/route'
import * as stats from '@/app/api/stats/hands/route'
import * as checkout from '@/app/api/billing/checkout/route'
import * as portal from '@/app/api/billing/portal/route'
import * as recovery from '@/app/api/recovery/route'

type Handler = (request: NextRequest, context: never) => Promise<Response>
const context = { params: Promise.resolve({ id: 's1', code: 'abc12345' }) } as never
const hand = { players: [null, null], board: [], odds: {} }
function call(handler: unknown, method: string, headers: Record<string, string>, body: unknown = hand) {
  return (handler as Handler)(new NextRequest('https://pokerlab.test/api/x', {
    method, headers, ...(method !== 'GET' && { body: JSON.stringify(body) }),
  }), context)
}

beforeEach(() => {
  vi.resetAllMocks()
  mock.auth.mockResolvedValue({ user: { id: 'bob' } })
  mock.limit.mockResolvedValue({ ok: true })
})

describe('a tab that still shows another account', () => {
  it.each([
    ['searches', searches, ['GET', 'POST', 'DELETE']], ['searches/[id]', search, ['GET', 'PATCH', 'DELETE']],
    ['share', share, ['GET', 'POST']], ['share/[code]', shared, ['PATCH', 'DELETE']],
    ['ranges', ranges, ['GET', 'POST']], ['solves', solves, ['GET', 'POST']], ['stats/hands', stats, ['GET']],
    ['billing/checkout', checkout, ['POST']], ['billing/portal', portal, ['POST']],
  ])('gets 409 from %s and reads or changes nothing', async (_, route, methods) => {
    for (const method of methods) {
      const res = await call(route[method as keyof typeof route], method, { 'X-PokerLab-Account': 'ann' })
      expect(res.status, method).toBe(409)
    }
    expect(mock.touched).not.toHaveBeenCalled()
  })

  it('cannot create a recovery code, which would open the other account', async () => {
    const headers = { 'X-PokerLab-Account': 'ann', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }
    expect((await call(recovery.POST, 'POST', headers, { action: 'issue', password: 'hunter22' })).status).toBe(409)
    expect(mock.touched).not.toHaveBeenCalled()
  })

  it('cannot store its hand through a beacon, which has no headers', async () => {
    expect((await call(searches.POST, 'POST', {}, { ...hand, account: 'ann' })).status).toBe(409)
    expect(mock.touched).not.toHaveBeenCalled()
  })
})
