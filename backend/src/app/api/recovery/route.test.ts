import { describe, it, expect, beforeEach, vi } from 'vitest'
import bcrypt from 'bcryptjs'
import { createHash } from 'node:crypto'
import { credentialVersion } from '@/lib/credentialVersion'
import { POST } from './route'

const mock = vi.hoisted(() => ({
  auth: vi.fn(),
  limit: vi.fn(),
  db: {
    user: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    verificationToken: {
      create: vi.fn(), deleteMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}))
vi.mock('@/auth', () => ({ auth: mock.auth }))
vi.mock('@/lib/rateLimit', () => ({ limit: mock.limit, getClientIp: () => '127.0.0.1' }))
vi.mock('@/lib/prisma', () => ({ prisma: mock.db }))

const password = 'a test passphrase'
const account = { id: 'u1', password: bcrypt.hashSync(password, 4) }
const issue = { action: 'issue', password }
const reset = { action: 'reset', username: '  Player  ', password: 'a new test passphrase', code: 'x'.repeat(43) }
const stored = { identifier: 'password-recovery:u1', expires: new Date(Date.now() + 100000) }
const { user, verificationToken: tokens, $transaction } = mock.db

function request(fields: object, headers = {}) {
  return POST(new Request('https://pokerlab.test/api/recovery', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://pokerlab.test', ...headers },
    body: JSON.stringify(fields),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  mock.auth.mockResolvedValue(null)
  mock.limit.mockResolvedValue({ ok: true, retryAfter: 0 })
  user.findUnique.mockResolvedValue(account)
  user.updateMany.mockResolvedValue({ count: 1 })
  tokens.findUnique.mockResolvedValue(stored)
  tokens.deleteMany.mockResolvedValue({ count: 1 })
  $transaction.mockImplementation(fn => fn(mock.db))
})

describe('account recovery', () => {
  it('rejects cross-origin and non-JSON requests before account access', async () => {
    expect((await request(issue, { Origin: 'https://other.test' })).status).toBe(403)
    expect((await request(reset, { 'Sec-Fetch-Site': 'same-site' })).status).toBe(403)
    expect((await request(reset, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect((await request(issue, { 'Content-Type': 'text/plain' })).status).toBe(415)
    expect((await request({ ...issue, name: 'a'.repeat(4096) })).status).toBe(413)
    expect(mock.auth).not.toHaveBeenCalled()
    expect(user.findUnique).not.toHaveBeenCalled()
  })

  it('limits attempts by IP and issuance by signed-in user', async () => {
    const blocked = { ok: false, retryAfter: 120 }
    mock.limit.mockResolvedValueOnce(blocked)
    const res = await request(reset)
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('120')
    expect(mock.limit).toHaveBeenCalledWith('login', 'recovery:ip:127.0.0.1')
    mock.auth.mockResolvedValue({ user: { id: account.id } })
    mock.limit.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(blocked)
    expect((await request(issue)).status).toBe(429)
    expect(mock.limit).toHaveBeenLastCalledWith('login', 'recovery:account:u1')
    expect(user.findUnique).not.toHaveBeenCalled()
  })

  it('requires a session and current password for issuance and excludes OAuth accounts', async () => {
    expect((await request(issue)).status).toBe(401)
    mock.auth.mockResolvedValue({ user: { id: account.id } })
    expect((await request({ ...issue, password: 'wrong' })).status).toBe(403)
    user.findUnique.mockResolvedValue({ password: null })
    expect((await request(issue)).status).toBe(403)
    expect($transaction).not.toHaveBeenCalled()
  })

  it('rotates only the authenticated user’s hashed code for a year and returns it once', async () => {
    mock.auth.mockResolvedValue({ user: { id: account.id } })
    const res = await request({ ...issue, username: 'another-player', userId: 'u2' })
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('no-store')
    const { code } = await res.json()
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(tokens.deleteMany).toHaveBeenCalledWith({ where: { identifier: stored.identifier } })
    const { data } = tokens.create.mock.calls[0][0]
    expect(data.identifier).toBe(stored.identifier)
    expect(data.token).toBe(createHash('sha256').update(code).digest('hex'))
    expect(JSON.stringify(data)).not.toContain(code)
    expect((data.expires.valueOf() - Date.now()) / 86400000).toBeCloseTo(365)
    const second = await request(issue)
    expect((await second.json()).code).not.toBe(code)
  })

  it('cannot issue from a password that changed during verification', async () => {
    mock.auth.mockResolvedValue({ user: { id: account.id } })
    user.updateMany.mockResolvedValue({ count: 0 })
    expect((await request(issue)).status).toBe(409)
    expect(tokens.create).not.toHaveBeenCalled()
  })

  it('rejects unknown, expired, unrelated and cross-user codes without revealing the account', async () => {
    let message
    for (const record of [null, { ...stored, expires: new Date(0) },
      { ...stored, identifier: 'some@email.test' }, { ...stored, identifier: 'password-recovery:u2' }]) {
      tokens.findUnique.mockResolvedValueOnce(record)
      const res = await request(reset)
      expect(res.status).toBe(400)
      const text = await res.text()
      message ??= text
      expect(text).toBe(message)
    }
    user.findUnique.mockResolvedValueOnce({ ...account, password: null })
    expect(await (await request(reset)).text()).toBe(message)
    expect($transaction).not.toHaveBeenCalled()
  })

  it('prevents signed-in resets and rejects malformed input and bcrypt truncation', async () => {
    mock.auth.mockResolvedValueOnce({ user: { id: account.id } })
    expect((await request(reset)).status).toBe(409)
    for (const fields of [{ password: 123 }, { password: 'short' }, { password: '€'.repeat(25) }, { code: '' }, { username: 'user@host' }]) {
      expect((await request({ ...reset, ...fields })).status).toBe(400)
    }
    expect(tokens.findUnique).not.toHaveBeenCalled()
  })

  it('consumes a valid code, updates bcrypt and invalidates old sessions together', async () => {
    const res = await request(reset)
    expect(await res.json()).toEqual({ ok: true })
    expect(user.findUnique).toHaveBeenCalledWith({ where: { email: 'player' }, select: { id: true, password: true } })
    expect(tokens.deleteMany).toHaveBeenCalledWith({ where: {
      identifier: stored.identifier, expires: { gt: expect.any(Date) },
      token: createHash('sha256').update(reset.code).digest('hex'),
    } })
    expect($transaction).toHaveBeenCalledTimes(1)
    const { where, data } = user.update.mock.calls[0][0]
    expect(where.id).toBe(account.id)
    expect(await bcrypt.compare(reset.password, data.password)).toBe(true)
    const marker = tokens.upsert.mock.calls[0][0]
    expect(marker.where.token).toBe('password-session:u1')
    expect(marker.update.identifier).toBe(credentialVersion(data.password))
    expect(marker.create.identifier).toBe(marker.update.identifier)
  })

  it('a concurrent second redemption or rotation cannot replace a password', async () => {
    tokens.deleteMany.mockResolvedValue({ count: 0 })
    const res = await request(reset)
    expect(res.status).toBe(400)
    // a browser can repeat a reset by itself when its answer was lost
    expect((await res.json()).error).toContain('sign in with your new password')
    expect(user.update).not.toHaveBeenCalled()
    expect(tokens.upsert).not.toHaveBeenCalled()
  })

  it('never echoes internal errors or sensitive request data', async () => {
    $transaction.mockRejectedValue(new Error(reset.password))
    const res = await request(reset)
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain(reset.password)
  })
})
