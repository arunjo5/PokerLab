import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// the real redirect() throws, which ends the render
const redirect = vi.hoisted(() => vi.fn((url: string) => { throw new Error(`to ${url}`) }))
vi.mock('next/navigation', () => ({ redirect }))

import * as page from '@/app/page'

beforeEach(() => { redirect.mockClear() })
afterEach(() => { vi.unstubAllEnvs() })

it('sends a visitor of the api root to the site', () => {
  vi.stubEnv('APP_URL', 'http://localhost:5173')
  expect(() => page.default()).toThrow('to http://localhost:5173')
  // APP_URL is read per request, not once at build time
  expect(page).toHaveProperty('dynamic', 'force-dynamic')
})

it('answers with plain text when APP_URL is not set', () => {
  vi.stubEnv('APP_URL', '')
  expect(page.default()).toBe('PokerLab API')
  expect(redirect).not.toHaveBeenCalled()
})
