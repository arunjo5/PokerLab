import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { PlayerError } from '@/lib/players'
import { GET } from './route'

const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $queryRaw: vi.fn(),
  playerDirectory: { findUnique: vi.fn() }, observation: { findMany: vi.fn() },
}))
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'owner' } }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: async () => ({ ok: true }) }))
vi.mock('@/lib/plan', () => ({ getPlan: async () => ({ plan: 'free' }) }))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
const get = () => GET(new NextRequest('https://pokerlab.test/api/observations'))
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

it('logs an unexpected error but keeps it out of the response', async () => {
  const error = new Error('private database details')
  db.$transaction.mockRejectedValueOnce(error)
  const res = await get()
  expect(res.status).toBe(500)
  expect(await res.text()).not.toContain('private database details')
  expect(console.error).toHaveBeenCalledTimes(1)
  expect(console.error).toHaveBeenCalledWith(expect.any(String), error)
})

it('does not log a refused request', async () => {
  db.$transaction.mockRejectedValueOnce(new PlayerError('Unknown ID.', 404))
  expect((await get()).status).toBe(404)
  expect(console.error).not.toHaveBeenCalled()
})
