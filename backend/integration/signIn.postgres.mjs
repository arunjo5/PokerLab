// The real sign-in code and PostgreSQL. Only Google's answers are replaced.
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { handlers } from '@/auth'
import { prisma } from '@/lib/prisma'

vi.hoisted(() => Object.assign(process.env, {
  AUTH_SECRET: 'test-only', AUTH_URL: 'http://localhost', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret',
}))

const alice = { id: randomUUID(), email: 'alice-' + randomUUID().slice(0, 8), name: 'Alice' }
const bob = { sub: randomUUID(), email: randomUUID() + '@example.com', name: 'Bob' }
const password = 'long enough 1'

beforeAll(async () => {
  await prisma.user.create({ data: { ...alice, password: bcrypt.hashSync(password, 4) } })
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  vi.stubGlobal('fetch', async input => {
    const site = 'https://accounts.google.com', url = String(input.url ?? input), now = Math.floor(Date.now() / 1000)
    if (url === site + '/.well-known/openid-configuration') {
      return Response.json({ issuer: site, authorization_endpoint: site + '/auth', token_endpoint: site + '/token', userinfo_endpoint: site + '/userinfo' })
    }
    if (url !== site + '/token') throw new Error('Unexpected request: ' + url)
    return Response.json({ access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', scope: 'openid',
      id_token: [part({ alg: 'RS256' }), part({ iss: site, aud: 'gid', iat: now, exp: now + 60, ...bob }), 'sig'].join('.') })
  })
})
afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { in: [alice.email, bob.email] } } })
  await prisma.verificationToken.deleteMany({ where: { identifier: 'signed-out' } })
  await prisma.$disconnect()
})

// a browser sends back the cookies it got
function browser(cookies = {}) {
  const call = async (path, form) => {
    const res = await handlers[form ? 'POST' : 'GET'](new NextRequest('http://localhost/api/auth/' + path, {
      method: form ? 'POST' : 'GET',
      headers: { cookie: Object.entries(cookies).map(c => c.join('=')).join('; '), 'content-type': 'application/x-www-form-urlencoded' },
      body: form && new URLSearchParams(form).toString(),
    }))
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/)
      if (value) cookies[name] = value; else delete cookies[name]
    }
    return res
  }
  const send = async (path, form) => call(path, { ...await (await call('csrf')).json(), ...form })
  return {
    copy: () => browser({ ...cookies }),
    signIn: () => send('callback/credentials', { username: alice.email, password }),
    google: async () => { await send('signin/google'); return call('callback/google?code=abc') },
    signOut: () => send('signout'),
    user: async () => (await (await call('session')).json())?.user,
  }
}

it('gives a new Google user an account of their own while someone else is signed in, and keeps no tokens', async () => {
  const shared = browser()
  await shared.signIn()
  expect(await shared.user()).toMatchObject({ id: alice.id })
  await shared.google()
  const { id } = await prisma.user.findUnique({ where: { email: bob.email } })
  expect(await shared.user()).toMatchObject({ id, name: 'Bob' })
  expect(await prisma.account.findMany({ where: { userId: { in: [id, alice.id] } } })).toEqual([{
    id: expect.any(String), userId: id, type: 'oidc', provider: 'google', providerAccountId: bob.sub,
    access_token: null, refresh_token: null, id_token: null, expires_at: null, token_type: null, scope: null, session_state: null,
  }])
  const later = browser()
  await later.google()
  expect(await later.user()).toMatchObject({ id })
})

it('ends every copy of a session at the sign-out, and no other session', async () => {
  const here = browser(), elsewhere = browser()
  await here.signIn()
  await elsewhere.signIn()
  const copy = here.copy()
  expect(await copy.user()).toMatchObject({ id: alice.id })
  await here.signOut()
  expect(await here.user()).toBeUndefined()
  expect(await copy.user()).toBeUndefined()
  expect(await elsewhere.user()).toMatchObject({ id: alice.id })
})
