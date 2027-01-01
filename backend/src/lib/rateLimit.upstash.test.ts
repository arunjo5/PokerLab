import { afterEach, expect, it, vi } from 'vitest'

// The installed package with a stand-in for Redis that counts like its two scripts.
const counts = vi.hoisted(() => new Map<string, number>())
vi.mock('@upstash/redis', () => ({
  Redis: {
    fromEnv: () => ({
      evalsha: async (_hash: string, [key, previous, ...rest]: string[], args: number[]) => {
        const used = counts.get(key) ?? 0
        if (!rest.length) { // fixed window
          counts.set(key, used + 1)
          return [used + 1, args[0]]
        }
        const [max, now, window] = args
        const before = Math.floor((1 - (now % window) / window) * (counts.get(previous) ?? 0))
        if (before + used >= max) return [-1, max]
        counts.set(key, used + 1)
        return [max - before - used - 1, max]
      },
    }),
  },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.each([['save', 60], ['read', 120]] as const)('gives the whole %s allowance back after the wait it names', async (kind, n) => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake.upstash.io')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'tok')
  vi.useFakeTimers({ now: new Date('2026-12-28T12:00:20Z') })
  const { limit } = await import('@/lib/rateLimit')
  const accepted = async () => {
    for (let i = 0; ; i++) {
      const { ok, retryAfter } = await limit(kind, 'user')
      if (!ok) return [i, retryAfter]
    }
  }
  expect(await accepted()).toEqual([n, 40])
  vi.setSystemTime(Date.now() + 40_100)
  expect(await accepted()).toEqual([n, 60])
})
