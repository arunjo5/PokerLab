import { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { getPlan } from '@/lib/plan'

// Pro-only derived statistics and backfills.
export async function requirePro(userId: string) {
  const { plan } = await getPlan(userId)
  if (plan === 'pro') return null
  return NextResponse.json({ error: 'Session stats are a Pro feature', code: 'pro_required' }, { status: 403 })
}

export { STATS_VERSION, validStats } from './statsValidation'

export type ReplayJson = Prisma.JsonObject
