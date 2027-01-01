import { NextRequest, NextResponse } from 'next/server'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { getPlan, type Plan } from '@/lib/plan'
import { archiveTraining } from '@/lib/trainingArchive'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { lostRace } from '@/lib/retry'
import {
  BANK_PAGE, FREE_BANK, FREE_DAILY, FREE_HISTORY, MAX_TRAINING_BODY, TRAINING_PAGE,
  freeDaily, freeExercise, nextCursor, readCursor, requiresPro, sameReservation, validOperation, type BankItem, type TrainingOperation,
} from '@/lib/training'

const headers = { 'Cache-Control': 'private, no-store' }
const json = (data: object, status = 200) => NextResponse.json(data, { headers, status })
const invalid = () => json({ code: 'invalid_training', error: 'Invalid training request.' }, 400)
type Tx = Prisma.TransactionClient

async function allowance(db: Tx, userId: string, plan: Plan, now: Date) {
  if (plan === 'pro') return null
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const usage = await db.trainingSession.aggregate({
    where: { userId, startedAt: { gte: new Date(start), lt: new Date(start + 86400000) } },
    _sum: { charged: true },
  })
  return Math.max(0, FREE_DAILY - (usage._sum.charged ?? 0))
}

export async function GET(request: NextRequest) {
  try {
    const who = await userGate(request, 'read')
    if (who.error) return who.error
    const cursor = readCursor(request.nextUrl.searchParams.get('cursor'))
    if (!cursor) return invalid()
    const { userId } = who
    const [finishedAt, id] = cursor.history ?? []
    const [dueAt, key] = cursor.bank ?? []
    const { plan } = await getPlan(userId)
    const pro = plan === 'pro'
    if (!pro && (cursor.history || cursor.bank)) {
      return json({ code: 'pro_required', error: 'Full training history requires Pro.', plan }, 403)
    }
    const now = new Date()
    const [remaining, saved, sessions, mistakes, months] = await Promise.all([
      allowance(prisma, userId, plan, now),
      prisma.trainingMistake.count({ where: { userId } }),
      cursor.history === null ? [] : prisma.trainingSession.findMany({
        where: { userId, finishedAt: { not: null }, summary: { not: Prisma.DbNull },
          ...(finishedAt && { OR: [{ finishedAt: { lt: finishedAt } }, { finishedAt, id: { lt: id } }] }) },
        orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
        take: pro ? TRAINING_PAGE + 1 : FREE_HISTORY, select: { id: true, summary: true, finishedAt: true },
      }),
      cursor.bank === null ? [] : prisma.trainingMistake.findMany({
        where: { userId, ...(dueAt && { OR: [{ dueAt: { gt: dueAt } }, { dueAt, key: { gt: key } }] }) },
        orderBy: [{ dueAt: 'asc' }, { key: 'asc' }],
        take: BANK_PAGE + 1, select: { key: true, item: true, searchId: true, dueAt: true },
      }),
      pro && cursor.history === undefined ? prisma.trainingMonth.findMany({
        where: { userId }, orderBy: [{ month: 'desc' }, { mode: 'asc' }],
        select: { month: true, mode: true, sessions: true, count: true, graded: true, correct: true },
      }) : undefined,
    ])
    const run = sessions[TRAINING_PAGE - 1], spot = mistakes[BANK_PAGE - 1]
    const bank = mistakes.slice(0, BANK_PAGE).map(row => {
      const item = row.item as Prisma.JsonObject
      const ref = item?.ref as Prisma.JsonObject | undefined
      return row.searchId === null && ref?.handId ? { ...item, archived: true } : item
    })
    // After Pro ends the bank can hold more than Free shows. Start with what can be practiced.
    const playable = (item: Prisma.JsonObject) => !item.archived && freeExercise(item as BankItem)
    return json({
      plan, remaining, resetIn: 86400000 - now.getTime() % 86400000,
      history: sessions.slice(0, TRAINING_PAGE).map(row => row.summary), months,
      bank: pro ? bank : [...bank.filter(playable), ...bank.filter(item => !playable(item))].slice(0, FREE_BANK), saved,
      nextCursor: nextCursor(
        sessions.length > TRAINING_PAGE ? [run.finishedAt!.toISOString(), run.id] : null,
        pro && mistakes.length > BANK_PAGE ? [spot.dueAt.toISOString(), spot.key] : null,
      ),
    })
  } catch (error) {
    console.error('Error loading training:', error)
    return json({ error: 'Could not load training.' }, 500)
  }
}

type Finish = Extract<TrainingOperation, { op: 'finish' }>

// A device clock can be days off. Keep the intervals but count from now. Small
// differences stay, since the browser compares due dates with its own clock.
function correctDates({ summary, changes }: Finish, now: Date) {
  const off = now.getTime() - Date.parse(summary.at)
  if (Math.abs(off) < 5 * 60_000) return { summary, changes }
  return {
    summary: { ...summary, at: now.toISOString() },
    changes: changes.map(({ key, item }) => ({
      key, item: item && { ...item, due: new Date(Date.parse(item.due) + off).toISOString() },
    })),
  }
}

// Returns how many new items didn't fit.
async function updateBank(tx: Tx, userId: string, plan: Plan, changes: Finish['changes']) {
  if (!changes.length) return 0
  const items = changes.flatMap(({ item }) => item ? [item] : [])
  // A hand deleted during the set leaves an archived mistake, as it does later.
  const handIds = items.flatMap(item => item.ref.handId ? [item.ref.handId] : [])
  const hands = new Set(handIds.length ? (await tx.search.findMany({
    where: { id: { in: handIds }, userId, isReplay: true }, select: { id: true },
  })).map(row => row.id) : [])

  // Delete and reinsert changed items in bulk, so even a 100-question finish
  // takes a bounded number of queries. Keep the most recent Free items.
  const changed = changes.map(change => change.key)
  const remove = [...changed]
  let add = items
  if (plan === 'free' && items.length) {
    const existing = await tx.trainingMistake.findMany({
      where: { userId }, orderBy: [{ updatedAt: 'desc' }, { key: 'asc' }],
      select: { key: true }, take: FREE_BANK + 1,
    })
    if (existing.length > FREE_BANK) {
      // A lapsed Pro account may have older items outside the Free preview.
      // Allow edits but don't discard that archive to make room for new items.
      const known = await tx.trainingMistake.findMany({
        where: { userId, key: { in: changed } }, select: { key: true },
      })
      const keys = new Set(known.map(row => row.key))
      add = items.filter(item => keys.has(item.key))
    } else {
      add = items.slice(-FREE_BANK)
      remove.push(...existing.filter(row => !changed.includes(row.key))
        .slice(FREE_BANK - add.length).map(row => row.key))
    }
  }
  await tx.trainingMistake.deleteMany({ where: { userId, key: { in: remove } } })
  if (add.length) await tx.trainingMistake.createMany({
    data: add.map(item => {
      const { handId } = item.ref
      return { userId, key: item.key, searchId: handId && hands.has(handId) ? handId : null, dueAt: new Date(item.due), item }
    }),
  })
  return items.length - add.length
}

async function apply(tx: Tx, userId: string, plan: Plan, op: TrainingOperation) {
  const now = new Date()
  const remaining = await allowance(tx, userId, plan, now)
  if (op.op === 'remove') {
    await tx.trainingMistake.deleteMany({ where: { userId, key: op.key } })
    return json({ plan, remaining })
  }
  const where = { userId_id: { userId, id: op.id } }
  const prior = await tx.trainingSession.findUnique({
    where, select: { mode: true, count: true, custom: true, charged: true, finishedAt: true },
  })
  if (op.op === 'start') {
    if (prior) {
      if (sameReservation(prior, op)) return json({ plan, remaining })
      return json({ code: 'session_conflict', error: 'Training session ID already used.', plan, remaining }, 409)
    }
    if (plan === 'free' && requiresPro(op)) {
      return json({ code: 'pro_required', error: 'This training option requires Pro.', plan, remaining }, 403)
    }
    const charged = plan === 'free' && op.mode !== 'personal' ? op.count : 0
    if (remaining !== null && charged > remaining) {
      return json({
        code: 'daily_limit', error: 'Choose fewer exercises or try again after midnight UTC.',
        plan, cap: FREE_DAILY, remaining,
      }, 409)
    }
    const { id, mode, count, custom } = op
    await tx.trainingSession.create({ data: { userId, id, mode, count, custom, charged, startedAt: now, free: plan === 'free' } })
    return json({ plan, remaining: remaining === null ? null : remaining - charged })
  }
  if (!prior) return json({ code: 'session_not_found', error: 'Start this training session first.' }, 404)
  if (prior.mode !== op.summary.mode || prior.count < op.summary.count) return invalid()
  // Never replay bank changes after a successful finish, even when the client
  // lost the response and a newer session has since rescheduled the same item.
  if (!prior.finishedAt) {
    // Only Free reservations are charged. A run reserved on Pro can still be
    // completed after a downgrade. Personal runs only accept saved hand refs.
    if (plan === 'free' && prior.charged > 0 &&
      ((prior.mode === 'daily' && !freeDaily(op.summary)) || op.changes.some(({ item }) => item && !freeExercise(item)))) {
      return json({ code: 'pro_required', error: 'This training option requires Pro.', plan, remaining }, 403)
    }
    const { summary, changes } = correctDates(op, now)
    const skipped = await updateBank(tx, userId, plan, changes)
    await tx.trainingSession.update({ where, data: { finishedAt: now, summary } })
    if (plan === 'free') await archiveTraining(tx, userId, now)
    if (skipped) return json({ plan, remaining, skipped })
  }
  return json({ plan, remaining })
}

export async function POST(request: NextRequest) {
  try {
    const who = await userGate(request, 'save')
    if (who.error) return who.error
    const parsed = await readJsonBody(request, MAX_TRAINING_BODY)
    if (parsed.error) return parsed.error
    const op = parsed.data as unknown
    if (!validOperation(op)) return invalid()
    const { plan } = await getPlan(who.userId)
    // Competing tabs must not both spend the same allowance or finish the
    // same run twice. Wait for the account lock before reading either of them.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${who.userId} FOR UPDATE`
          return apply(tx, who.userId, plan, op)
        }, { isolationLevel: 'ReadCommitted', timeout: 30000 })
      } catch (error) {
        if (!lostRace(error)) throw error
      }
    }
    return json({ code: 'retry_training', error: 'Training changed while saving. Please retry.' }, 503)
  } catch (error) {
    console.error('Error saving training:', error)
    return json({ error: 'Could not save training.' }, 500)
  }
}
