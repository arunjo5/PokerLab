import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'

vi.mock('next-auth', () => ({
  default: (config: any) => {
    ;(globalThis as any).__authConfig = config
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }
  },
}))
vi.mock('next-auth/providers/credentials', () => ({ default: (cfg: any) => ({ id: 'credentials', ...cfg }) }))
vi.mock('next-auth/providers/google', () => ({ default: (cfg: any) => ({ id: 'google', ...cfg }) }))
vi.mock('@auth/prisma-adapter', () => ({ PrismaAdapter: () => ({}) }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: vi.fn() }, verificationToken: { findUnique: vi.fn() } } }))
// real bcrypt with a spy on compare so the dummy-hash path is observable
vi.mock('bcryptjs', async (importOriginal) => {
  const real: any = await importOriginal()
  const actual = real.default ?? real
  return { default: { ...actual, compare: vi.fn(actual.compare) } }
})

const DUMMY_HASH = '$2b$10$E8gu9h1g2PhgJpgBLSPRYOGW1q7Xl3Cq.VMwDkH1KbCCJTRjnfkZ.'
// fixture strings only — kept out of inline literals so secret scanners don't pair them
const CRED = { ok: 'open-sesame-123', wrong: 'nope-nope-nope', any: 'whatever', x: 'x' }

async function load(env: Record<string, string | undefined> = {}) {
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.stubEnv('GOOGLE_CLIENT_ID', env.GOOGLE_CLIENT_ID)
  vi.stubEnv('GOOGLE_CLIENT_SECRET', env.GOOGLE_CLIENT_SECRET)
  const { prisma } = await import('@/lib/prisma')
  const bcrypt: any = (await import('bcryptjs')).default
  await import('@/auth')
  return { config: (globalThis as any).__authConfig, prisma: prisma as any, bcrypt }
}

afterAll(() => vi.unstubAllEnvs())

describe('auth authorize()', () => {
  let config: any, prisma: any, bcrypt: any, authorize: any

  beforeEach(async () => {
    vi.clearAllMocks()
    ;({ config, prisma, bcrypt } = await load())
    authorize = config.providers[0].authorize
    prisma.user.findUnique.mockResolvedValue(null)
  })

  it('captures a credentials provider with an authorize function', () => {
    expect(config.providers[0].id).toBe('credentials')
    expect(typeof authorize).toBe('function')
  })

  it('unknown user returns null but still compares against the dummy hash', async () => {
    const res = await authorize({ username: 'ghost', password: CRED.any })
    expect(res).toBeNull()
    expect(bcrypt.compare).toHaveBeenCalledTimes(1)
    expect(bcrypt.compare).toHaveBeenCalledWith(CRED.any, DUMMY_HASH)
  })

  it('wrong password returns null', async () => {
    const hash = bcrypt.hashSync(CRED.ok, 4)
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', name: 'User One', email: 'u1', password: hash })
    expect(await authorize({ username: 'u1', password: CRED.wrong })).toBeNull()
  })

  it('correct password supplies an internal session version and never the hash', async () => {
    const hash = bcrypt.hashSync(CRED.ok, 4)
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', name: 'User One', email: 'u1', password: hash })
    const res = await authorize({ username: 'u1', password: CRED.ok })
    expect(res).toEqual({ id: 'u1', name: 'User One', email: 'u1', credentialVersion: expect.any(String) })
    expect(res.credentialVersion).not.toEqual(hash)
    expect('password' in res).toBe(false)
  })

  it('google-only account with null password is rejected even when compare passes', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'g1', name: 'G', email: 'g1', password: null })
    bcrypt.compare.mockResolvedValueOnce(true)
    expect(await authorize({ username: 'g1', password: CRED.any })).toBeNull()
  })

  it('lowercases and trims the username before the lookup', async () => {
    await authorize({ username: '  MixedCase  ', password: CRED.x })
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { email: 'mixedcase' } })
  })

  it('missing or blank credentials short-circuit before any db/hash work', async () => {
    for (const creds of [{ password: CRED.x }, { username: 'user' }, { username: '   ', password: CRED.x }]) {
      expect(await authorize(creds)).toBeNull()
    }
    expect(prisma.user.findUnique).not.toHaveBeenCalled()
    expect(bcrypt.compare).not.toHaveBeenCalled()
  })
})

describe('auth callbacks and session config', () => {
  let config: any

  beforeEach(async () => {
    vi.clearAllMocks()
    ;({ config } = await load())
  })

  it('jwt callback copies user.id to token.sub on sign-in', async () => {
    const token = await config.callbacks.jwt({ token: {}, user: { id: 'u42' } })
    expect(token.sub).toBe('u42')
  })

  it('jwt callback leaves sub unchanged without a user', async () => {
    const token = await config.callbacks.jwt({ token: { sub: 'u42' } })
    expect(token.sub).toBe('u42')
  })

  it('invalidates old password sessions on reset without revoking other accounts or Google sessions', async () => {
    const { config, prisma, bcrypt } = await load()
    const identity = { id: 'u1', name: 'Player', email: 'player' }
    const login = async () => {
      prisma.user.findUnique.mockResolvedValue({ ...identity, password: bcrypt.hashSync(CRED.ok, 4) })
      const user = await config.providers[0].authorize({ username: identity.email, password: CRED.ok })
      return config.callbacks.jwt({ token: { email: identity.email }, user })
    }
    const before = await login()
    const legacy = { email: identity.email, sub: identity.id }
    const query = prisma.verificationToken.findUnique
    query.mockResolvedValue(null)
    expect(await config.callbacks.jwt({ token: legacy })).toEqual(legacy)
    const after = await login()
    expect(after.credentialVersion).not.toBe(before.credentialVersion)
    query.mockImplementation(async ({ where }: any) =>
      where.token.startsWith('password-session:') ? { identifier: after.credentialVersion } : null)
    expect(await config.callbacks.jwt({ token: before })).toBeNull()
    expect(await config.callbacks.jwt({ token: legacy })).toBeNull()
    expect(await config.callbacks.jwt({ token: after })).toEqual(after)
    expect(query).toHaveBeenLastCalledWith({ where: { token: 'password-session:u1' }, select: { identifier: true } })
    query.mockClear()
    const google = { email: 'player@example.com', sub: 'g1' }
    expect(await config.callbacks.jwt({ token: google })).toEqual(google)
    expect(query).not.toHaveBeenCalled()
  })

  it('ends a signed-out session for every copy of its cookie, and only that session', async () => {
    const { config, prisma } = await load()
    const rows = new Map<string, object>()
    prisma.verificationToken.deleteMany = vi.fn()
    prisma.verificationToken.createMany = vi.fn(async ({ data }: any) => { rows.set(data.token, data) })
    prisma.verificationToken.findUnique.mockImplementation(async ({ where }: any) => rows.get(where.token) ?? null)
    const login = () => config.callbacks.jwt({ token: { email: 'g@example.com' }, user: { id: 'g1' } })
    const here = await login(), elsewhere = await login()
    const copy = { ...here }, renewed = { ...await config.callbacks.jwt({ token: { ...here } }), jti: 'new' }
    await config.events.signOut({ token: here })
    expect(await config.callbacks.jwt({ token: copy })).toBeNull()
    expect(await config.callbacks.jwt({ token: renewed })).toBeNull()
    expect(await config.callbacks.jwt({ token: elsewhere })).toMatchObject({ sub: 'g1' })
    prisma.verificationToken.findUnique.mockRejectedValue(new Error('connection lost'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await config.callbacks.jwt({ token: elsewhere })).toMatchObject({ sub: 'g1' })
    log.mockRestore()
  })

  it('keeps a password session when its version cannot be read', async () => {
    const { config, prisma } = await load()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const token = { sub: 'u1', email: 'player', credentialVersion: 'v1' }
    const query = prisma.verificationToken.findUnique
    query.mockRejectedValueOnce(new Error('connection lost'))
    expect(await config.callbacks.jwt({ token })).toEqual(token)
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
    query.mockResolvedValueOnce({ identifier: 'v2' })
    expect(await config.callbacks.jwt({ token })).toBeNull()
  })

  it('session callback copies token.sub to session.user.id', async () => {
    const out = await config.callbacks.session({ session: { user: {} }, token: { sub: 'u42' } })
    expect(out.user.id).toBe('u42')
  })

  it('session callback leaves user.id unset when token.sub is missing', async () => {
    const out = await config.callbacks.session({ session: { user: {} }, token: {} })
    expect('id' in out.user).toBe(false)
  })

  it('sends sign-in errors back to the app instead of the built-in Auth.js pages', () => {
    expect(config.pages).toEqual({ signIn: '/', error: '/' })
  })

  it('uses jwt sessions with a 7-day maxAge', () => {
    expect(config.session).toEqual({ strategy: 'jwt', maxAge: 604800 })
  })
})

describe('googleEnabled provider gating', () => {
  it('credentials only when google env vars are unset', async () => {
    const { config } = await load()
    expect(config.providers).toHaveLength(1)
    expect(config.providers[0].id).toBe('credentials')
  })

  it('adds the google provider when both env vars are set', async () => {
    const { config } = await load({ GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret' })
    expect(config.providers).toHaveLength(2)
    expect(config.providers[1].id).toBe('google')
    expect(config.providers[1].clientId).toBe('gid')
  })

  it('stores no Google tokens with the account', async () => {
    const { config } = await load({ GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret' })
    const tokens = { access_token: 'access', id_token: 'id', expires_at: 1, scope: 'openid', token_type: 'bearer' }
    expect(config.providers[1].account?.(tokens)).toEqual({})
  })

  it('stays credentials-only when the secret is missing', async () => {
    const { config } = await load({ GOOGLE_CLIENT_ID: 'gid' })
    expect(config.providers).toHaveLength(1)
  })
})
