import { beforeAll, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.stubEnv('GOOGLE_CLIENT_ID', 'client')
vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret')
vi.stubEnv('AUTH_SECRET', 'test-secret')
vi.stubEnv('AUTH_URL', 'https://site.example')
vi.stubGlobal('fetch', async () => Response.json({
  issuer: 'https://accounts.google.com', authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
}))

let handlers: typeof import('@/auth').handlers
beforeAll(async () => { ({ handlers } = await import('@/auth')) })

// the site proxies /api to another host, so the request itself names the API's address
it('Google returns to AUTH_URL, not to the host that received the request', async () => {
  const api = 'https://api.example/api/auth'
  const csrf = await handlers.GET(new NextRequest(api + '/csrf'))
  const { csrfToken } = await csrf.json()
  const res = await handlers.POST(new NextRequest(api + '/signin/google', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrf.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') },
    body: new URLSearchParams({ csrfToken, callbackUrl: 'https://site.example' }).toString(),
  }))
  const google = new URL(res.headers.get('location')!)
  expect(google.searchParams.get('redirect_uri')).toBe('https://site.example/api/auth/callback/google')
})
