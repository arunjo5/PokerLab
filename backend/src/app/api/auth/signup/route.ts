import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { limit, getClientIp } from '@/lib/rateLimit'
import { readJsonBody, cleanName } from '@/lib/body'
import { cutName } from '@/lib/players'

export async function POST(request: NextRequest) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const parsed = await readJsonBody(request, 4 * 1024)
    if (parsed.error) return parsed.error
    const { username: rawUsername, password, name } = parsed.data
    const username = (rawUsername || '').toString().trim().toLowerCase()

    if (!username || !password) {
      return NextResponse.json({ error: 'Username and password are required' }, { status: 400 })
    }
    if (username.length < 3 || username.length > 32) {
      return NextResponse.json({ error: 'Username must be 3–32 characters' }, { status: 400 })
    }
    if (!/^[a-z0-9._-]+$/.test(username)) {
      return NextResponse.json({ error: 'Username may only contain letters, numbers, and . _ -' }, { status: 400 })
    }
    // bcrypt ignores everything after 72 bytes
    if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
      return NextResponse.json({ error: 'Use at least 8 characters and at most 72 bytes for your password.' }, { status: 400 })
    }

    // name lookups have a limit of their own; only new accounts use the sign-up limits
    const ip = getClientIp(request)
    const tries = await limit('signupTry', ip)
    if (!tries.ok) {
      return NextResponse.json(
        { error: 'Too many attempts. Try again in a few minutes.' },
        { status: 429, headers: { 'Retry-After': String(tries.retryAfter) } }
      )
    }

    // Username is stored in the `email` column (legacy field reused).
    const existing = await prisma.user.findUnique({ where: { email: username } })
    if (existing) {
      return NextResponse.json({ error: 'Username is already taken' }, { status: 400 })
    }

    const rl = await limit('signup', ip)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many sign-ups from this network. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }
    const rlAll = await limit('signupAll', 'all')
    if (!rlAll.ok) {
      return NextResponse.json(
        { error: 'Sign-ups are busy right now. Try again shortly.' },
        { status: 429, headers: { 'Retry-After': String(rlAll.retryAfter) } }
      )
    }

    const hash = await bcrypt.hash(password, 10)
    const displayName = cutName(cleanName((name && String(name).trim()) || username), 80)
    const user = await prisma.user.create({
      data: {
        email: username,
        name: displayName,
        password: hash,
      },
    })
    return NextResponse.json({ user: { id: user.id, username: user.email, name: user.name } })
  } catch (err) {
    // someone else took the name after the lookup
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'Username is already taken' }, { status: 400 })
    }
    console.error('signup error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
