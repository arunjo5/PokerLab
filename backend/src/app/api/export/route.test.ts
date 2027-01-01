import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { search: { findMany: vi.fn() } } }))
vi.mock('@/lib/rateLimit', () => ({ limit: vi.fn() }))

import { GET } from './route'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { limit } from '@/lib/rateLimit'

const mock = (f: unknown) => f as ReturnType<typeof vi.fn>
const get = (query = '', headers: Record<string, string> = {}) =>
  GET(new NextRequest('https://example.test/api/export' + query, { headers }))
const rows = (count: number) => Array.from({ length: count }, (_, i) => ({
  id: 'row-' + String(i + 1).padStart(3, '0'),
  replay: { board: [{ v: 'A', s: 's' }], actions: [{ type: 'check' }] },
}))

beforeEach(() => {
  vi.resetAllMocks()
  mock(auth).mockResolvedValue({ user: { id: 'owner' } })
  mock(limit).mockResolvedValue({ ok: true })
  mock(prisma.search.findMany).mockResolvedValue([])
})

describe('export archive', () => {
  it('requires a session and rejects cross-site requests before reading any hands', async () => {
    expect((await get('', { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect(auth).not.toHaveBeenCalled()
    mock(auth).mockResolvedValue(null)
    expect((await get()).status).toBe(401)
    expect(prisma.search.findMany).not.toHaveBeenCalled()
  })

  it('honors the user read quota', async () => {
    mock(limit).mockResolvedValue({ ok: false, retryAfter: 13 })
    const response = await get()
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('13')
    expect(limit).toHaveBeenCalledWith('read', 'owner')
    expect(prisma.search.findMany).not.toHaveBeenCalled()
  })

  it('restricts full hand data to the session owner even with a supplied userId or foreign cursor', async () => {
    const sample = rows(2)
    mock(prisma.search.findMany).mockResolvedValue(sample)
    const response = await get('?userId=other&cursor=foreign')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(prisma.search.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner', id: { gt: 'foreign' } },
      omit: { userId: true },
      orderBy: { id: 'asc' },
      take: 101,
    })
    expect(await response.json()).toEqual({ sessionHistory: true, hands: sample, nextCursor: null })
  })

  it('uses the last exported row as cursor and never skips or repeats the probe row', async () => {
    const all = rows(101)
    mock(prisma.search.findMany).mockResolvedValueOnce(all).mockResolvedValueOnce(all.slice(100))
    const first = await (await get()).json()
    expect(first).toEqual({ sessionHistory: true, hands: all.slice(0, 100), nextCursor: 'row-100' })
    expect(prisma.search.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { userId: 'owner' } }))
    const second = await (await get('?cursor=' + first.nextCursor)).json()
    expect(prisma.search.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { userId: 'owner', id: { gt: 'row-100' } },
    }))
    expect(second.nextCursor).toBeNull()
    expect([...first.hands, ...second.hands]).toEqual(all)
  })

  it('closes empty and exactly full final pages without extra requests', async () => {
    expect(await (await get()).json()).toEqual({ sessionHistory: true, hands: [], nextCursor: null })
    const full = rows(100)
    mock(prisma.search.findMany).mockResolvedValue(full)
    expect(await (await get()).json()).toEqual({ sessionHistory: true, hands: full, nextCursor: null })
  })

  it('paginates by UTF-8 bytes when the hand payload limit is reached first', async () => {
    const all = rows(100).map(row => ({ ...row, replay: { ...row.replay, notes: '♠'.repeat(15000) } }))
    mock(prisma.search.findMany).mockResolvedValue(all)
    const { hands, nextCursor } = await (await get()).json()
    const bytes = (n: number) => all.slice(0, n).reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0)
    expect(hands.length).toBeGreaterThan(0)
    expect(hands.length).toBeLessThan(100)
    expect(bytes(hands.length)).toBeLessThanOrEqual(3_500_000)
    expect(bytes(hands.length + 1)).toBeGreaterThan(3_500_000)
    expect(nextCursor).toBe(all[hands.length - 1].id)
  })

  it('rejects malformed cursors before querying the archive', async () => {
    expect((await get('?cursor=%00')).status).toBe(400)
    expect((await get('?cursor=' + 'a'.repeat(101))).status).toBe(400)
    expect(prisma.search.findMany).not.toHaveBeenCalled()
  })

  it('returns a non-cacheable error without exposing database details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mock(prisma.search.findMany).mockRejectedValue(new Error('database details'))
    const response = await get()
    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ error: 'Could not export hand history' })
    expect(log).toHaveBeenCalledTimes(1)
  })
})
