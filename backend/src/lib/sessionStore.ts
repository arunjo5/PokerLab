import { Prisma, type ImportSession } from '@prisma/client'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { prisma } from './prisma'
import { assertUnique, decodePart, encodePart, uploadStep } from './sessionUpload'
import { imported, sessionKey } from './sessionSql'
import {
  archiveConflict, checkSeat, ledgerConflict, personalFields, progress, publicMeasurement,
  publicSession, receipt, replaySession, SESSION_BYTES, SESSION_PAGE, sessionGroup, sessionIndex, SessionError,
  type Batch, type Measurement, type Report, type SessionEdit,
} from './sessionData'

type Tx = Prisma.TransactionClient
const stamp = (date: Date | null) => date?.toISOString() ?? null
function report(s: ImportSession): Report {
  return { id: s.id, label: s.label, expected: s.expected, complete: s.complete,
    received: s.received, upload: s.upload.toISOString(), importedAt: s.importedAt.toISOString(),
    playedAt: stamp(s.playedAt) }
}

// Versioned tuple: omits repeated field names and compresses only when
// worthwhile. Size stays proportional to measurements, never to replay size.
export function pack(item: Measurement) {
  const raw = Buffer.from(JSON.stringify([item.name, personalFields.map(k => item.stats[k]),
    item.insight, item.observationKey]))
  if (raw.length > 256) {
    const deflated = deflateRawSync(raw, { level: 3 })
    if (deflated.length < raw.length) return Buffer.concat([Buffer.from([2]), deflated])
  }
  return Buffer.concat([Buffer.from([1]), raw])
}
export function unpack(data: Uint8Array) {
  const raw = data[0] === 2 ? inflateRawSync(data.subarray(1)) : Buffer.from(data.subarray(1))
  const [name, values, insight, observationKey] = JSON.parse(raw.toString('utf8'))
  const stats = Object.fromEntries(personalFields.flatMap((k, i) =>
    k === 'currency' && values[i] == null ? [] : [[k, values[i]]])) as Measurement['stats']
  return { name, insight, stats, ...(observationKey && { observationKey }) }
}

export async function listSessions(userId: string) {
  const [summaries, replays, ledgers, observations] = await Promise.all([
    prisma.importSession.findMany({ where: { userId }, include: { _count: { select: { hands: true } } } }),
    prisma.$queryRaw<{ id: string; label: string | null; playedAt: Date | null; importedAt: Date; replays: number; favorites: number }[]>`
      SELECT ${sessionKey} AS id, max(left(replay #>> '{session,label}', 200)) AS label,
        min("playedAt") AS "playedAt", max("createdAt") AS "importedAt", count(*)::int AS replays,
        count(*) FILTER (WHERE favorite)::int AS favorites
      FROM "Search" WHERE "userId" = ${userId} AND ${imported} GROUP BY 1`,
    prisma.$queryRaw<{ id: string; label: string | null; playedAt: string | null; createdAt: Date }[]>`
      SELECT "sessionId" AS id, summary->>'label' AS label, summary->>'start' AS "playedAt", "createdAt"
      FROM "LedgerEntry" WHERE "userId" = ${userId} AND "sessionId" IS NOT NULL`,
    prisma.$queryRaw<{ id: string; playedAt: Date | null; observations: number }[]>`
      SELECT k AS id, min("playedAt") AS "playedAt", count(*)::int AS observations
      FROM "Observation", unnest(array_prepend("sessionId", memberships)) k
      WHERE "userId" = ${userId} GROUP BY 1`,
  ])
  return sessionIndex([
    ...replays.map(r => ({ ...r, playedAt: stamp(r.playedAt), importedAt: stamp(r.importedAt) })),
    ...ledgers.map(r => ({ ...r, ledger: true, importedAt: stamp(r.createdAt) })),
    ...observations.map(r => ({ ...r, playedAt: stamp(r.playedAt) })),
  ], summaries.map(s => ({ ...report(s), hands: s._count.hands })))
}

export async function measurements(userId: string, sessionId: string | null, cursor: string | null, exporting = false) {
  // A value boundary survives concurrent deletions, unlike a row cursor.
  const rows = await prisma.sessionHand.findMany({
    where: { userId, ...(sessionId && { sessionId }), ...(cursor && { handId: { gt: cursor } }) },
    include: { session: true }, orderBy: { handId: 'asc' }, take: SESSION_PAGE + 1,
  })
  const replays = await prisma.search.findMany({
    where: { userId, isReplay: true, handId: { in: rows.map(r => r.handId) } },
    select: { id: true, handId: true },
  })
  const ids = new Map(replays.map(r => [r.handId, r.id]))
  const items = []
  let bytes = 0
  for (const r of rows.slice(0, SESSION_PAGE)) {
    const item = { handId: r.handId, playedAt: stamp(r.playedAt), ...unpack(r.data) }
    const row = { ...(exporting ? publicMeasurement(item) : item), replayId: ids.get(r.handId) || null,
      session: publicSession(report(r.session)) }
    bytes += Buffer.byteLength(JSON.stringify(row))
    if (bytes > SESSION_BYTES) break
    items.push(row)
  }
  return { items, nextCursor: items.length < rows.length ? rows[items.length - 1].handId : null }
}

// Reconcile older randomly named imports only on a matching deal. Preserve
// shared table data and never choose between competing financial records.
async function joinSessions(tx: Tx, userId: string, target: Report, others: string[]) {
  const { id, label } = target
  const sources = Prisma.join(others)
  const ledgers = await tx.ledgerEntry.count({ where: { userId, sessionId: { in: [id, ...others] } } })
  if (ledgers > 1) throw new SessionError(ledgerConflict)
  await tx.ledgerEntry.updateMany({ where: { userId, sessionId: { in: others } }, data: { sessionId: id } })
  await tx.$executeRaw`
    UPDATE "Search" SET replay = jsonb_set(replay, '{session}',
      (replay->'session') || ${JSON.stringify({ id, label })}::jsonb)
    WHERE "userId" = ${userId} AND ${imported} AND (
      replay #>> '{session,id}' IN (${sources}) OR
      (replay #>> '{session,id}' = ${id} AND replay #>> '{session,label}' IS DISTINCT FROM ${label}))`
  await tx.$executeRaw`
    UPDATE "Observation" o SET
      "sessionId" = CASE WHEN "sessionId" IN (${sources}) THEN ${id} ELSE "sessionId" END,
      memberships = ARRAY(
        SELECT DISTINCT CASE WHEN k IN (${sources}) THEN ${id} ELSE k END
        FROM unnest(o.memberships) k
        WHERE NOT (o."sessionId" IN (${sources}, ${id}) AND k IN (${sources}, ${id}))
      )
    WHERE "userId" = ${userId} AND ("sessionId" IN (${sources})
      OR memberships && ARRAY[${sources}]::text[])`
  await tx.sessionHand.updateMany({ where: { userId, sessionId: { in: others } }, data: { sessionId: id } })
  await tx.importSession.deleteMany({ where: { userId, id: { in: others } } })
}

// The user may be restoring an archived replay from a stale browser tab.
// Resolve its current group and label inside the same transaction that
// inserts the replay, even if the user renamed or merged sessions meanwhile.
export async function linkReplays(tx: Tx, userId: string, pending: Prisma.SearchCreateManyInput[]) {
  const candidates = pending.filter(r => r.isReplay && r.handId && r.replay && typeof r.replay === 'object' && !Array.isArray(r.replay))
  if (!candidates.length) return pending
  const linked = await tx.sessionHand.findMany({
    where: { userId, handId: { in: candidates.map(r => r.handId!) } }, include: { session: true },
  })
  const groups = new Map(linked.map(h => [h.handId, h]))
  return pending.map(row => {
    const group = row.handId && row.isReplay && groups.get(row.handId)
    if (!group) return row
    const replay = row.replay as Prisma.JsonObject
    checkSeat(unpack(group.data), replay.hero ?? (replay.stats as Prisma.JsonObject | undefined)?.hero)
    return { ...row, replay: { ...replay, session: replaySession(report(group.session)) } }
  })
}

async function publish(tx: Tx, userId: string, batch: Batch) {
  const incoming = new Map(batch.items.map(item => [item.handId, item]))
  const ids = Array.from(incoming.keys())
  const packed = batch.items.map(pack)
  const prior = await tx.sessionHand.findMany({ where: { userId, handId: { in: ids } } })
  const replays = ids.length ? await tx.$queryRaw<{ handId: string; sessionId: string; hero: number | null; playedAt: Date | null }[]>`
    SELECT "handId", ${sessionKey} AS "sessionId", coalesce(nullif(replay->'hero','null'::jsonb), replay#>'{stats,hero}') AS hero, "playedAt"
    FROM "Search" WHERE "userId" = ${userId} AND ${imported} AND "handId" IN (${Prisma.join(ids)})` : []
  for (const r of prior) checkSeat(incoming.get(r.handId)!, unpack(r.data).stats.hero)
  for (const r of replays) checkSeat(incoming.get(r.handId)!, r.hero)
  const matches = [...prior, ...replays].map(r => r.sessionId)
  const groups = await tx.importSession.findMany({
    where: { userId, id: { in: [batch.session.id, ...matches] } },
    include: { _count: { select: { hands: true } } },
  })
  const { id, others, existing } = sessionGroup(batch, matches, groups.map(report))
  const hands = groups.reduce((n, s) => n + s._count.hands, ids.length - prior.length)
  const saved = progress(batch, id, existing, hands)
  await tx.importSession.upsert({ where: { userId_id: { userId, id } },
    create: { userId, ...saved }, update: saved })
  if (others.length) await joinSessions(tx, userId, saved, others)
  // Repeated saves of the same log should not rewrite thousands of
  // unchanged measurements or discard a date learned from a ledger.
  const dates = new Map([...replays, ...prior].filter(r => r.playedAt).map(r => [r.handId, r.playedAt]))
  const stored = new Map(prior.map(r => [r.handId, r]))
  const changed = batch.items.flatMap(({ handId, playedAt }, i) => {
    const old = stored.get(handId)
    const date = stamp(dates.get(handId) ?? null) ?? playedAt ?? null
    if (old && date === stamp(old.playedAt) && packed[i].equals(old.data)) return []
    return [{ userId, handId, sessionId: id, data: packed[i], playedAt: date }]
  })
  const replaced = changed.filter(r => stored.has(r.handId)).map(r => r.handId)
  if (replaced.length) await tx.sessionHand.deleteMany({ where: { userId, handId: { in: replaced } } })
  if (changed.length) await tx.sessionHand.createMany({ data: changed })
  if (replays.length) {
    const info = JSON.stringify(batch.items.map(({ handId, playedAt, observationKey }) => ({ handId, playedAt, observationKey })))
    await tx.$executeRaw`
      UPDATE "Search" s SET "playedAt" = coalesce(s."playedAt", (h."playedAt")::timestamp),
        replay = s.replay || jsonb_build_object('session', ${JSON.stringify(replaySession(saved))}::jsonb)
          || jsonb_strip_nulls(jsonb_build_object(
            'playedAt', coalesce(s.replay->>'playedAt', h."playedAt"),
            'observationKey', coalesce(s.replay->>'observationKey', h."observationKey")))
      FROM jsonb_to_recordset(${info}::jsonb) AS h("handId" text, "playedAt" text, "observationKey" text)
      WHERE s."userId" = ${userId} AND s."isReplay" AND s."handId" = h."handId"
        AND (s.replay->'session' IS DISTINCT FROM ${JSON.stringify(replaySession(saved))}::jsonb
          OR (s."playedAt" IS NULL AND h."playedAt" IS NOT NULL)
          OR (s.replay->>'observationKey' IS NULL AND h."observationKey" IS NOT NULL))`
  }
  return receipt(saved, hands, batch)
}

// Work in bounded groups to avoid loading a large history into memory.
// Every group is part of the same account transaction. A conflict in the
// very last deal rolls back all earlier writes, including replay relinking.
async function finishUpload(tx: Tx, userId: string, uploadId: string, batch: Batch) {
  const seen = new Set<string>()
  let after = -1
  let session = batch.session
  for (;;) {
    const parts = await tx.sessionUploadPart.findMany({
      where: { userId, uploadId, offset: { gt: after } }, orderBy: { offset: 'asc' },
      select: { offset: true, payload: true }, take: 6,
    })
    const items = parts.flatMap(row => decodePart(row.payload!))
    const last = parts.length < 6
    if (last) items.push(...batch.items)
    assertUnique(items, seen)
    if (last && seen.size !== batch.expected) throw new SessionError('Incomplete upload. Please reimport the whole file.')
    const saved = await publish(tx, userId, { ...batch, items, session })
    if (last) return saved
    after = parts[parts.length - 1].offset
    session = { ...session, id: saved.id, label: saved.label }
  }
}

export async function storeBatch(userId: string, batch: Batch) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
    const now = new Date()
    // Expiration is indexed. Also reclaim abandoned chunks from users who
    // never sign back in, without a separate cron or operator cleanup.
    if (!batch.offset) await tx.sessionUploadPart.deleteMany({ where: { expiresAt: { lte: now } } })
    if (!batch.uploadId) return publish(tx, userId, batch)

    const uploadId = batch.uploadId
    const where = { userId, uploadId }
    const parts = await tx.sessionUploadPart.findMany({
      where: { ...where, expiresAt: { gt: now } }, orderBy: { offset: 'asc' },
      select: { offset: true, count: true, signature: true, digest: true, expiresAt: true, publishedId: true },
    })
    const step = uploadStep(batch, parts)
    if (step.publishedId) {
      const saved = await tx.importSession.findUnique({
        where: { userId_id: { userId, id: step.publishedId } }, include: { _count: { select: { hands: true } } },
      })
      if (!saved) throw new SessionError('This session changed. Reopen the file and retry.')
      return receipt(report(saved), saved._count.hands, batch)
    }
    if (step.pending) {
      if (step.restart) await tx.sessionUploadPart.deleteMany({ where })
      if (!step.duplicate) await tx.sessionUploadPart.create({
        data: { ...step.header, userId, payload: encodePart(batch.items) },
      })
      return step.pending
    }
    const saved = await finishUpload(tx, userId, uploadId, batch)
    await tx.sessionUploadPart.deleteMany({ where })
    await tx.sessionUploadPart.create({ data: { ...step.header, userId, publishedId: saved.id } })
    return saved
  }, { timeout: 30000 })
}

export async function editSession(userId: string, edit: SessionEdit) {
  const { id } = edit
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
    const where = { userId, id }
    const scope = Prisma.sql`"userId" = ${userId} AND ${imported} AND replay #>> '{session,id}' = ${id}`
    const linked = Prisma.sql`"userId" = ${userId} AND ("sessionId" = ${id} OR ${id} = ANY(memberships))`
    const summary = await tx.importSession.findUnique({ where: { userId_id: where } })
    if (edit.op === 'archive') {
      const missing = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Search" s WHERE ${scope} AND NOT EXISTS (
          SELECT 1 FROM "SessionHand" h WHERE h."userId" = s."userId" AND h."sessionId" = ${id}
            AND h."handId" = s."handId") LIMIT 1`
      if (!summary?.complete || missing.length) throw new SessionError(archiveConflict)
      await tx.$executeRaw`DELETE FROM "Search" WHERE ${scope}
        ${edit.keepFavorites !== false ? Prisma.sql`AND NOT favorite` : Prisma.empty}`
    } else if (edit.op === 'rename') {
      const label = edit.label
      if (summary) await tx.importSession.update({ where: { userId_id: where }, data: { label } })
      const replays = await tx.$executeRaw`
        UPDATE "Search" SET replay = jsonb_set(replay, '{session,label}', to_jsonb(${label}::text)) WHERE ${scope}`
      const ledgers = await tx.$executeRaw`
        UPDATE "LedgerEntry" SET summary = jsonb_set(summary, '{label}', to_jsonb(${label}::text)), "updatedAt" = now()
        WHERE "userId" = ${userId} AND "sessionId" = ${id}`
      if (!summary && !replays && !ledgers) throw new SessionError('Session not found.', 404)
    } else {
      // A pending file can overlap a deleted game even if its source ID
      // differs. Do not let a late final chunk resurrect deleted history.
      await tx.sessionUploadPart.deleteMany({ where: { userId, OR: [{ publishedId: null }, { publishedId: id }] } })
      const deleted = await tx.importSession.deleteMany({ where })
      const replays = await tx.$executeRaw`DELETE FROM "Search" WHERE ${scope}`
      const ledgers = await tx.ledgerEntry.deleteMany({ where: { userId, sessionId: id } })
      const removed = await tx.$executeRaw`
        DELETE FROM "Observation" WHERE "userId" = ${userId} AND "sessionId" = ${id}
          AND cardinality(array_remove(memberships, ${id})) = 0`
      const shared = await tx.$executeRaw`
        UPDATE "Observation" SET
          "sessionId" = CASE WHEN "sessionId" = ${id} THEN (array_remove(memberships, ${id}))[1] ELSE "sessionId" END,
          memberships = CASE WHEN "sessionId" = ${id} THEN (array_remove(memberships, ${id}))[2:]
            ELSE array_remove(memberships, ${id}) END
        WHERE ${linked}`
      if (!deleted.count && !replays && !ledgers.count && !removed && !shared) throw new SessionError('Session not found.', 404)
    }
    return { success: true }
  }, { timeout: 30000 })
}
