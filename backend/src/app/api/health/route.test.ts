import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ query: vi.fn(), upstash: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: h.query } }))
vi.mock('@upstash/redis', () => ({ Redis: { fromEnv: () => ({}) } }))
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow() { return {} }
    static fixedWindow() { return {} }
    limit() { return h.upstash() }
  },
}))

// rateLimit.ts reads the env and keeps its breaker at module level, so load a fresh copy
async function load(upstash: boolean) {
  vi.resetModules()
  vi.stubEnv('UPSTASH_REDIS_REST_URL', upstash ? 'https://fake.upstash.io' : undefined)
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', upstash ? 'tok' : undefined)
  return import('@/app/api/health/route')
}

beforeEach(() => {
  h.query.mockResolvedValue([{ '?column?': 1 }])
  h.upstash.mockResolvedValue({ success: true, reset: Date.now() + 1000 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('health GET', () => {
  it('runs per request instead of once during the build', async () => {
    expect(await load(false)).toHaveProperty('dynamic', 'force-dynamic')
  })

  it('says which limiter answered', async () => {
    const up = await (await load(true)).GET()
    expect(up.status).toBe(200)
    expect(await up.json()).toEqual({ ok: true, limiter: 'upstash' })

    const unset = await (await load(false)).GET()
    expect(await unset.json()).toEqual({ ok: true, limiter: 'memory' })
  })

  it('reports the memory fallback while upstash is down, and still answers 200', async () => {
    h.upstash.mockRejectedValue(new Error('fetch failed'))
    const { GET } = await load(true)
    for (let i = 0; i < 2; i++) {
      const res = await GET()
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true, limiter: 'memory' })
    }
    expect(h.upstash).toHaveBeenCalledTimes(1)
  })

  it('answers 503 when the database is down', async () => {
    h.query.mockRejectedValue(new Error('unreachable'))
    const res = await (await load(true)).GET()
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ ok: false })
  })
})
