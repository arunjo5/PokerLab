import { canonicalRows } from '@/lib/playerStore'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { readJsonBody, cleanName } from '@/lib/body'
import { expandHand } from '@/lib/handStorage'
import { accountChanged } from '@/lib/gate'
import { limit } from '@/lib/rateLimit'

const MAX_NAME = 200

async function ownedSearch(userId: string, id: string) {
  return id.includes('\0') ? null : prisma.search.findFirst({ where: { id, userId } })
}

// another request deleted the hand after the lookup
const gone = (err: unknown) => (err as { code?: string })?.code === 'P2025'

// the full row (replay actions, range lists) for opening a hand
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed
    const rl = await limit('read', session.user.id)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }
    const { id } = await params
    const search = await ownedSearch(session.user.id, id)
    if (!search) {
      return NextResponse.json({ error: 'Search not found' }, { status: 404 })
    }
    return NextResponse.json({ search: expandHand((await canonicalRows([search], session.user.id))[0]) })
  } catch (error) {
    console.error('Error fetching search:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed

    const rl = await limit('save', session.user.id)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }

    const { id } = await params
    const found = await ownedSearch(session.user.id, id)
    if (!found) {
      return NextResponse.json({ error: 'Search not found' }, { status: 404 })
    }

    const parsed = await readJsonBody(request, 8 * 1024)
    if (parsed.error) return parsed.error
    const body = parsed.data
    const data: any = {}
    if (typeof body.favorite === 'boolean') data.favorite = body.favorite
    if (typeof body.name === 'string' && body.name.length <= MAX_NAME) data.name = cleanName(body.name)
    if (body.touch === true) data.lastAccessedAt = new Date()

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }

    const updated = await prisma.search.update({ where: { id }, data })
    return NextResponse.json({ search: expandHand((await canonicalRows([updated], session.user.id))[0]) })
  } catch (err) {
    if (gone(err)) return NextResponse.json({ error: 'Search not found' }, { status: 404 })
    console.error('PATCH search error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const session = await auth()
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const changed = accountChanged(request, session.user.id)
    if (changed) return changed

    const rl = await limit('save', session.user.id)
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
      )
    }

    const { id } = await params
    const found = await ownedSearch(session.user.id, id)
    if (!found) {
      return NextResponse.json({ error: 'Search not found or access denied' }, { status: 404 })
    }

    await prisma.search.delete({ where: { id } })
    return NextResponse.json({ message: 'Search deleted successfully' })
  } catch (err) {
    if (gone(err)) return NextResponse.json({ error: 'Search not found or access denied' }, { status: 404 })
    console.error('DELETE search error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
