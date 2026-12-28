import type { PrismaClient } from '@prisma/client'

// Also used by the isolated Local Pro fixture.
export function isDataReset(value: unknown) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === 2 && 'op' in value && value.op === 'resetData' &&
    'confirmation' in value && value.confirmation === 'RESET ALL DATA'
}

export function resetPokerData(db: PrismaClient, userId: string) {
  return db.$transaction(async tx => {
    // Same account lock as session imports and player edits. Inserts with
    // foreign keys to this user also wait until the reset commits.
    const [owner] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
    if (!owner) throw new Error('Account unavailable.')
    const where = { userId }
    await tx.sessionUploadPart.deleteMany({ where })
    await tx.importSession.deleteMany({ where }) // cascades to SessionHand
    await tx.ledgerEntry.deleteMany({ where })
    await tx.observation.deleteMany({ where })
    await tx.playerDirectory.deleteMany({ where })
    await tx.trainingMistake.deleteMany({ where })
    await tx.search.deleteMany({ where })
    await tx.savedRange.deleteMany({ where })
    await tx.savedSolve.deleteMany({ where })
    await tx.shareLink.deleteMany({ where })
    await tx.trainingMonth.deleteMany({ where })

    // Preserve only the Free allowance spent today, including unfinished
    // reservations. No original exercise, run ID, report or play time survives.
    const start = new Date()
    start.setUTCHours(0, 0, 0, 0)
    const { _sum: { charged } } = await tx.trainingSession.aggregate({
      where: { userId, startedAt: { gte: start, lt: new Date(start.getTime() + 86400000) } },
      _sum: { charged: true },
    })
    await tx.trainingSession.deleteMany({ where })
    if (charged) {
      // The colon is outside valid training IDs. This charge cannot be
      // resumed or appear in history, and expires via normal Free archival.
      await tx.trainingSession.create({
        data: { userId, id: 'quota:today', mode: 'quota', count: 0, custom: false, charged, free: true, startedAt: start },
      })
    }
  }, { timeout: 30000 })
}
