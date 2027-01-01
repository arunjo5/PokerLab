import { NextRequest } from 'next/server'
import { encode } from 'next-auth/jwt'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const secret = 'test-only'
const users = new Map<string, any>()
const links = new Map<string, string>()

vi.mock('@/lib/prisma', () => ({ prisma: { verificationToken: { findUnique: async () => null } } }))
vi.mock('@auth/prisma-adapter', () => ({
  PrismaAdapter: () => ({
    getUser: async (id: string) => users.get(id) ?? null,
    getUserByEmail: async (email: string) => [...users.values()].find(u => u.email === email) ?? null,
    getUserByAccount: async (a: any) => users.get(links.get(a.providerAccountId) ?? '') ?? null,
    createUser: async (user: any) => { users.set(user.email, { ...user, id: user.email }); return users.get(user.email) },
    linkAccount: async (a: any) => { links.set(a.providerAccountId, a.userId) },
  }),
}))

// Google's discovery document and token answer; nothing leaves the machine
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
function googleAnswers(person: { sub: string; email: string; name: string }) {
  vi.stubGlobal('fetch', async (input: any) => {
    const url = String(input.url ?? input)
    if (url === 'https://accounts.google.com/.well-known/openid-configuration') {
      return Response.json({ issuer: 'https://accounts.google.com', authorization_endpoint: 'https://accounts.google.com/auth',
        token_endpoint: 'https://accounts.google.com/token', userinfo_endpoint: 'https://accounts.google.com/userinfo' })
    }
    if (url !== 'https://accounts.google.com/token') throw new Error('Unexpected request: ' + url)
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: 'https://accounts.google.com', aud: 'gid', iat: now, exp: now + 60, ...person }
    return Response.json({ access_token: 'x', token_type: 'bearer', id_token: [part({ alg: 'RS256' }), part(claims), 'sig'].join('.') })
  })
}

async function signInWithGoogle(cookies: Record<string, string>) {
  const { handlers } = await import('@/auth')
  const call = async (path: string, form?: Record<string, string>) => {
    const res: Response = await handlers[form ? 'POST' : 'GET'](new NextRequest('http://localhost:3000/api/auth/' + path, {
      method: form ? 'POST' : 'GET',
      headers: { cookie: Object.entries(cookies).map(c => c.join('=')).join('; '), 'content-type': 'application/x-www-form-urlencoded' },
      body: form && new URLSearchParams(form).toString(),
    }))
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/)!
      if (value) cookies[name] = value; else delete cookies[name]
    }
    return res
  }
  const { csrfToken } = await (await call('csrf')).json()
  await call('signin/google', { csrfToken })
  await call('callback/google?code=abc')
  return (await (await call('session')).json())?.user
}

const BOB = { sub: 'g-bob', email: 'bob@example.com', name: 'Bob' }
const aliceCookie = async () => ({ 'authjs.session-token':
  await encode({ token: { sub: 'alice', email: 'alice', name: 'Alice' }, secret, salt: 'authjs.session-token' }) })

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', secret)
  vi.stubEnv('AUTH_URL', undefined)
  vi.stubEnv('GOOGLE_CLIENT_ID', 'gid')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'gsecret')
  users.clear(); links.clear()
  users.set('alice', { id: 'alice', email: 'alice', name: 'Alice' })
  googleAnswers(BOB)
})
afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it('gives a new Google user their own account while someone else is still signed in', async () => {
  expect(await signInWithGoogle(await aliceCookie())).toMatchObject({ name: 'Bob', id: BOB.email })
  expect(links.get(BOB.sub)).toBe(BOB.email)
})

it('opens the existing account of a Google user while someone else is still signed in', async () => {
  await signInWithGoogle({})
  expect(await signInWithGoogle(await aliceCookie())).toMatchObject({ name: 'Bob', id: BOB.email })
})

it('keeps opening a username account that already has a Google account linked', async () => {
  links.set(BOB.sub, 'alice')
  expect(await signInWithGoogle({})).toMatchObject({ name: 'Alice', id: 'alice' })
})
