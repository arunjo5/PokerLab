import type { Prisma } from '@prisma/client'
import { FREE_REPORTS } from './training'

// Free shows five reports. The others stay stored for an upgrade. Beyond
// FREE_REPORTS only counts by month and mode remain, which Pro shows as
// earlier sessions. The reservation row keeps its daily charge
// and idempotency key through the current UTC day and one week of retries.
// Only runs explicitly started under the new Free policy can be archived.
export async function archiveTraining(tx: Prisma.TransactionClient, userId: string, now: Date) {
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 7))
  await tx.$executeRaw`
    WITH old AS (
      SELECT id, mode, "finishedAt", summary
      FROM "TrainingSession"
      WHERE "userId" = ${userId} AND free AND "finishedAt" IS NOT NULL AND summary IS NOT NULL
      ORDER BY "finishedAt" DESC, id DESC OFFSET ${FREE_REPORTS}
    ), archived AS (
      UPDATE "TrainingSession" s SET summary = NULL FROM old
      WHERE s."userId" = ${userId} AND s.id = old.id AND s.summary IS NOT NULL
      RETURNING date_trunc('month', old."finishedAt")::date AS month, old.mode, old.summary
    )
    INSERT INTO "TrainingMonth" ("userId", month, mode, sessions, count, graded, correct, ms, solved, "evLoss")
    SELECT ${userId}, month, mode, count(*)::int, sum((summary->>'count')::int)::int,
      sum((summary->>'graded')::int)::int, sum((summary->>'correct')::int)::int,
      sum((summary->>'ms')::bigint)::bigint, sum((summary->>'solved')::int)::int,
      sum((summary->>'evLoss')::double precision)
    FROM archived GROUP BY month, mode
    ON CONFLICT ("userId", month, mode) DO UPDATE SET
      sessions = "TrainingMonth".sessions + excluded.sessions, count = "TrainingMonth".count + excluded.count,
      graded = "TrainingMonth".graded + excluded.graded, correct = "TrainingMonth".correct + excluded.correct,
      ms = "TrainingMonth".ms + excluded.ms, solved = "TrainingMonth".solved + excluded.solved,
      "evLoss" = "TrainingMonth"."evLoss" + excluded."evLoss"`
  await tx.$executeRaw`
    DELETE FROM "TrainingSession" WHERE "userId" = ${userId} AND free
      AND summary IS NULL AND coalesce("finishedAt", "startedAt") < ${cutoff}`
}
