import { createHash, randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { auth } from '@/auth'
import { readJsonBody } from '@/lib/body'
import { credentialVersion, SESSION_SECONDS, versionKey } from '@/lib/credentialVersion'
import { accountChanged } from '@/lib/gate'
import { prisma } from '@/lib/prisma'
import { getClientIp, limit } from '@/lib/rateLimit'

const YEAR = 365 * 24 * 60 * 60 * 1000
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex')
const slot = (userId: string) => 'password-recovery:' + userId
const headers = { 'Cache-Control': 'private, no-store' }
const error = (message: string, status = 400) => NextResponse.json({ error: message }, { status, headers })
const invalid = () => error('Invalid username or recovery code. Check that the code hasn’t expired or been used. If you have just used it, sign in with your new password.')

async function throttle(key: string) {
  const result = await limit('login', 'recovery:' + key)
  if (!result.ok) {
    return NextResponse.json({ error: 'Too many attempts. Try again in a few minutes.' }, {
      status: 429, headers: { ...headers, 'Retry-After': String(result.retryAfter) },
    })
  }
}

async function issue(request: Request, password: string) {
  const userId = (await auth())?.user?.id
  if (!userId) return error('Sign in first.', 401)
  const changed = accountChanged(request, userId)
  if (changed) return changed
  const blocked = await throttle('account:' + userId)
  if (blocked) return blocked
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { password: true } })
  if (!user?.password || !await bcrypt.compare(password, user.password)) return error('Check your current password.', 403)

  const code = randomBytes(32).toString('base64url')
  const identifier = slot(userId)
  const created = await prisma.$transaction(async tx => {
    // Serialize rotations with resets on the same user row. A password verified
    // before a concurrent reset must never issue a code for the new password.
    const lock = await tx.user.updateMany({
      where: { id: userId, password: user.password }, data: { updatedAt: new Date() },
    })
    if (!lock.count) return false
    await tx.verificationToken.deleteMany({ where: { identifier } })
    await tx.verificationToken.create({
      data: { identifier, token: hashCode(code), expires: new Date(Date.now() + YEAR) },
    })
    return true
  })
  if (!created) return error('Sign in again to generate a code.', 409)
  return NextResponse.json({ code }, { headers })
}

async function reset(username: string, code: string, password: string) {
  if (!/^[a-z0-9._-]{3,32}$/.test(username) || !/^[A-Za-z0-9_-]{43}$/.test(code)) return invalid()
  if (password.length < 8 || Buffer.byteLength(password) > 72) {
    return error('Use at least 8 characters and at most 72 bytes for your new password.')
  }
  if ((await auth())?.user?.id) return error('Sign out before resetting your password.', 409)
  // Check high-entropy proof before looking up a username or doing expensive hashing.
  const token = hashCode(code)
  const row = await prisma.verificationToken.findUnique({ where: { token } })
  if (!row || row.expires <= new Date() || !row.identifier.startsWith('password-recovery:')) return invalid()
  const user = await prisma.user.findUnique({ where: { email: username }, select: { id: true, password: true } })
  if (!user?.password || row.identifier !== slot(user.id)) return invalid()

  const hash = await bcrypt.hash(password, 10)
  const changed = await prisma.$transaction(async tx => {
    // Lock in the same order as issue(). Consume exactly one unexpired code
    // and change the password in one transaction, including revocation.
    const lock = await tx.user.updateMany({
      where: { id: user.id, password: user.password }, data: { updatedAt: new Date() },
    })
    if (!lock.count) return false
    const consumed = await tx.verificationToken.deleteMany({
      where: { identifier: slot(user.id), token, expires: { gt: new Date() } },
    })
    if (consumed.count !== 1) return false
    await tx.user.update({ where: { id: user.id }, data: { password: hash } })
    const marker = {
      identifier: credentialVersion(hash), expires: new Date(Date.now() + SESSION_SECONDS * 1000),
    }
    const key = versionKey(user.id)
    await tx.verificationToken.upsert({ where: { token: key }, create: { token: key, ...marker }, update: marker })
    return true
  })
  return changed ? NextResponse.json({ ok: true }, { headers }) : invalid()
}

export async function POST(request: Request) {
  try {
    // The browser posts JSON through the same-origin frontend proxy. Reject
    // cross-origin requests, including same-site subdomains and HTML forms.
    const site = request.headers.get('sec-fetch-site')
    const origin = request.headers.get('origin')
    if (site ? site !== 'same-origin' : !origin ||
      (origin !== new URL(request.url).origin && origin !== process.env.APP_URL?.replace(/\/+$/, ''))) {
      return error('Forbidden', 403)
    }
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return error('Expected JSON.', 415)
    }
    const blocked = await throttle('ip:' + getClientIp(request))
    if (blocked) return blocked
    const parsed = await readJsonBody(request, 4096)
    if (parsed.error) return parsed.error
    const { action, username, code, password } = parsed.data ?? {}
    if (typeof password !== 'string' || !password || password.length > 200) return error('Enter a valid password.')
    if (action === 'issue') return await issue(request, password)
    if (action === 'reset' && typeof username === 'string' && typeof code === 'string') {
      return await reset(username.trim().toLowerCase(), code.trim(), password)
    }
    return error('Invalid recovery request.')
  } catch {
    // Never include credentials or a Prisma request containing a code in logs.
    return error('Recovery is temporarily unavailable. Please try again.', 500)
  }
}
