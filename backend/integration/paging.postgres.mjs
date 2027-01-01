// Prisma cuts some pages in its own memory. Check the SQL that it really sends.
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { GET as library } from '@/app/api/searches/route'
import { GET as stats } from '@/app/api/stats/hands/route'

const { sent, user } = vi.hoisted(() => ({ sent: [], user: { id: '' } }))
vi.mock('@/auth', () => ({ auth: () => ({ user }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }) }))
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@prisma/client')
  const prisma = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })
  prisma.$on('query', e => sent.push(e.query))
  return { prisma }
})

beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  user.id = (await prisma.user.create({ data: { id: randomUUID() } })).id
  await prisma.search.createMany({ data: Array.from({ length: 250 }, (_, i) => ({
    userId: user.id, isReplay: true, players: [], board: [], odds: {}, replay: {},
    playedAt: i % 3 ? new Date(Date.UTC(2026, 3, 15, 8, i)) : null,
  })) })
})
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: user.id } })
  await prisma.$disconnect()
})

it.each([['library', library, 'searches'], ['statistics', stats, 'hands']])('reads one page of the %s at a time', async (_, route, key) => {
  const ids = []
  let cursor = null
  do {
    sent.length = 0
    const response = await route(new NextRequest('http://localhost/test?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')))
    expect(response.status).toBe(200)
    const page = await response.json()
    const queries = () => sent.filter(sql => sql.includes('"Search"') && sql.includes('ORDER BY'))
    await vi.waitFor(() => expect(queries()).toHaveLength(1))
    expect(queries()[0]).toMatch(/ LIMIT \$\d+/)
    ids.push(...page[key].map(h => h.id))
    cursor = page.nextCursor
  } while (cursor)
  expect(ids).toHaveLength(250)
  expect(new Set(ids).size).toBe(250)
})
