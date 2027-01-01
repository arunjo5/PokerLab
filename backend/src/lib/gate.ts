import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { limit } from '@/lib/rateLimit'

type Kind = Parameters<typeof limit>[0]

// Another tab may have signed in as someone else since this page loaded.
// Tabs from before this check don't send their account.
export function accountChanged(request: Request, userId: string, shown: unknown = request?.headers.get('x-pokerlab-account')) {
  if (!shown || shown === userId) return null
  return NextResponse.json({ error: 'Your account changed. Refresh the page and try again.' }, { status: 409 })
}

// csrf + session + per-user rate limit for a mutating route
export async function userGate(request: NextRequest, kind: Kind) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  const session = await auth()
  if (!session?.user?.id) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const changed = accountChanged(request, session.user.id)
  if (changed) return { error: changed }
  const rl = await limit(kind, session.user.id)
  if (!rl.ok) {
    return {
      error: NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      ),
    }
  }
  return { userId: session.user.id }
}
