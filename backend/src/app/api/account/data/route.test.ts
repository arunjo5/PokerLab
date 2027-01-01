import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerError } from '@/lib/players'
import { POST } from './route'

const mock = vi.hoisted(() => ({
  auth: vi.fn(), limit: vi.fn(), resetIdentity: vi.fn(), db: { $transaction: vi.fn() },
}))
vi.mock('@/auth', () => ({ auth: mock.auth }))
vi.mock('@/lib/rateLimit', () => ({ limit: mock.limit }))
vi.mock('@/lib/prisma', () => ({ prisma: mock.db }))
vi.mock('@/lib/playerStore', async original => ({
  ...await original<typeof import('@/lib/playerStore')>(), resetIdentity: mock.resetIdentity,
}))

const reset = { op: 'resetData', confirmation: 'RESET ALL DATA' }
const identity = { op: 'resetIdentity', profileId: 'me', confirmation: 'RESET IDENTITY' }
const unlink = { op: 'unlinkSelf', profileId: 'me', ref: 'a'.repeat(64) }
function post(value: unknown, extra = {}, account: string | null = 'owner') {
  return POST(new NextRequest('https://pokerlab.test/api/account/data', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8', Origin: 'https://pokerlab.test',
      ...(account && { 'X-PokerLab-Account': account }), ...extra,
    },
    body: typeof value === 'string' ? value : JSON.stringify(value),
  }))
}
function unchanged() {
  expect(mock.db.$transaction).not.toHaveBeenCalled()
  expect(mock.resetIdentity).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  mock.auth.mockResolvedValue({ user: { id: 'owner' } })
  mock.limit.mockResolvedValue({ ok: true })
})

describe('account data controls', () => {
  it('restricts requests to same-origin JSON and caps the request size', async () => {
    expect((await post(reset, { Origin: 'https://other.test' })).status).toBe(403)
    expect((await post(reset, { Origin: '' })).status).toBe(403)
    expect((await post(reset, { 'Sec-Fetch-Site': 'same-site' })).status).toBe(403)
    expect((await post(reset, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect((await post(reset, { 'Content-Type': 'text/plain' })).status).toBe(415)
    expect((await post('{')).status).toBe(400)
    expect((await post(reset, { 'Content-Length': '4097' })).status).toBe(413)
    expect((await post({ ...reset, extra: '€'.repeat(1500) })).status).toBe(413)
    unchanged()
  })

  it('requires a signed-in account, applies save limits and refuses stale tabs', async () => {
    mock.auth.mockResolvedValueOnce(null)
    expect((await post(reset)).status).toBe(401)
    mock.limit.mockResolvedValueOnce({ ok: false, retryAfter: 30 })
    const blocked = await post(identity)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe('30')
    expect(mock.limit).toHaveBeenCalledWith('save', 'owner')
    for (const command of [reset, identity, unlink]) {
      expect((await post(command, {}, null)).status).toBe(409)
      const stale = await post(command, {}, 'another')
      expect(stale.status).toBe(409)
      expect((await stale.json()).error).toContain('Refresh')
    }
    unchanged()
  })

  it('requires the exact reset phrase and rejects extra fields and unrelated commands', async () => {
    for (const value of [null, [reset], {}, { op: 'resetAll', confirmation: 'RESET' },
      { op: 'resetData' }, { ...reset, confirmation: 'RESET IDENTITY' },
      { ...reset, confirmation: 'reset all data' }, { ...reset, confirmation: 'RESET ALL DATA ' },
      { ...reset, userId: 'other' }, { ...reset, profileId: 'me' }]) {
      expect((await post(value)).status).toBe(400)
    }
    unchanged()
  })

  it('scopes every deletion to the authenticated account in one transaction and never caches the result', async () => {
    const tables = ['sessionUploadPart', 'importSession', 'ledgerEntry', 'observation', 'playerDirectory',
      'trainingMistake', 'search', 'savedRange', 'savedSolve', 'shareLink', 'trainingMonth', 'trainingSession']
    const models = Object.fromEntries(tables.map(name => [name, { deleteMany: vi.fn() }]))
    const lock = vi.fn().mockResolvedValue([{ id: 'owner' }])
    const aggregate = vi.fn().mockResolvedValue({ _sum: { charged: 5 } })
    const create = vi.fn()
    Object.assign(models.trainingSession, { aggregate, create })
    mock.db.$transaction.mockImplementation(run => run({ $queryRaw: lock, ...models }))
    const res = await post(reset, { 'Sec-Fetch-Site': 'same-origin' })
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(await res.json()).toEqual({ ok: true })
    expect(mock.db.$transaction).toHaveBeenCalledTimes(1)
    expect(lock).toHaveBeenCalledWith(expect.anything(), 'owner')
    for (const name of tables) {
      expect(models[name].deleteMany.mock.calls, name).toEqual([[{ where: { userId: 'owner' } }]])
    }
    expect(aggregate.mock.calls[0][0].where.userId).toBe('owner')
    expect(create.mock.calls[0][0].data).toMatchObject({ userId: 'owner', count: 0, charged: 5 })
    expect(mock.resetIdentity).not.toHaveBeenCalled()
  })

  it('delegates both identity commands without a full reset and surfaces validation errors', async () => {
    for (const command of [identity, unlink]) {
      expect(await (await post(command)).json()).toEqual({ ok: true })
      expect(mock.resetIdentity).toHaveBeenLastCalledWith('owner', command)
    }
    mock.resetIdentity.mockRejectedValueOnce(new PlayerError('Unknown ID.', 404))
    const response = await post(unlink)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Unknown ID.' })
    expect(mock.db.$transaction).not.toHaveBeenCalled()
  })

  it('does not report success or expose internal errors when a write fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mock.db.$transaction.mockRejectedValueOnce(new Error('private database details'))
    const res = await post(reset)
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('private database details')
    expect(log).toHaveBeenCalledTimes(1)
  })
})
