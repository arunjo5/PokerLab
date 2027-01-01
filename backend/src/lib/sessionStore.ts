import { Prisma, type ImportSession } from '@prisma/client'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { prisma } from './prisma'
import { assertUnique, decodePart, encodePart, uploadStep } from './sessionUpload'
import { imported, sessionKey } from './sessionSql'
import {
  archiveConflict, checkPlayer, checkSeat, countSeats, deletedSession, keepCards, ledgerConflict, personalFields, progress, publicMeasurement,
  publicSession, READ_ROWS, receipt, replaySession, REPORT_BYTES, reportsFull, SESSION_BYTES, sessionGroup, sessionIndex, SessionError,
  type Batch, type Measurement, type Report, type SavedSeat, type Seats, type SessionEdit,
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
    item.insight, item.observationKey, ...(item.importVersion ? [item.importVersion] : [])]))
  if (raw.length > 256) {
    const deflated = deflateRawSync(raw, { level: 3 })
    if (deflated.length < raw.length) return Buffer.concat([Buffer.from([2]), deflated])
  }
  return Buffer.concat([Buffer.from([1]), raw])
}
export function unpack(data: Uint8Array) {
  const raw = data[0] === 2 ? inflateRawSync(data.subarray(1)) : Buffer.from(data.subarray(1))
  const [name, values, insight, observationKey, importVersion] = JSON.parse(raw.toString('utf8'))
  const stats = Object.fromEntries(personalFields.flatMap((k, i) =>
    k === 'currency' && values[i] == null ? [] : [[k, values[i]]])) as Measurement['stats']
  return { name, insight, stats, ...(observationKey && { observationKey }), ...(importVersion && { importVersion }) }
}

export async function listSessions(userId: string) {
  // One snapshot, or a merge between two reads lists a session twice.
  const [summaries, samples, replays, ledgers, observations] = await prisma.$transaction([
    prisma.importSession.findMany({ where: { userId }, include: { _count: { select: { hands: true } } } }),
    // The hands of one import share its version, so one per session will do.
    prisma.$queryRaw<{ id: string; data: Uint8Array }[]>`
      SELECT s.id, h.data FROM "ImportSession" s CROSS JOIN LATERAL (SELECT data FROM "SessionHand"
        WHERE "userId" = s."userId" AND "sessionId" = s.id ORDER BY "handId" LIMIT 1) h
      WHERE s."userId" = ${userId}`,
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
  ], { isolationLevel: 'RepeatableRead' })
  const versions = new Map(samples.map(r => [r.id, unpack(r.data).importVersion ?? 0]))
  return sessionIndex([
    ...replays.map(r => ({ ...r, playedAt: stamp(r.playedAt), importedAt: stamp(r.importedAt) })),
    ...ledgers.map(r => ({ ...r, ledger: true, importedAt: stamp(r.createdAt) })),
    ...observations.map(r => ({ ...r, playedAt: stamp(r.playedAt) })),
  ], summaries.map(s => ({ ...report(s), hands: s._count.hands, importVersion: versions.get(s.id) })))
}

export async function measurements(userId: string, sessionId: string | null, cursor: string | null, exporting = false) {
  // Prisma loads the sessions in a second query and fails if a merge removed one in between.
  const { rows, replays } = await prisma.$transaction(async tx => {
    // A value boundary survives concurrent deletions, unlike a row cursor.
    const rows = await tx.sessionHand.findMany({
      where: { userId, ...(sessionId && { sessionId }), ...(cursor && { handId: { gt: cursor } }) },
      include: { session: true }, orderBy: { handId: 'asc' }, take: READ_ROWS + 1,
    })
    const replays = await tx.search.findMany({
      where: { userId, isReplay: true, handId: { in: rows.map(r => r.handId) } },
      select: { id: true, handId: true },
    })
    return { rows, replays }
  }, { isolationLevel: 'RepeatableRead' })
  const ids = new Map(replays.map(r => [r.handId, r.id]))
  const items = []
  let bytes = 0
  for (const r of rows.slice(0, READ_ROWS)) {
    const item = { handId: r.handId, playedAt: stamp(r.playedAt), importVersion: 0, ...unpack(r.data) }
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
export async function linkReplays(tx: Tx, userId: string, pending: Prisma.SearchCreateManyInput[], reported = false) {
  const candidates = pending.filter(r => r.isReplay && r.handId && r.replay && typeof r.replay === 'object' && !Array.isArray(r.replay))
  if (!candidates.length) return pending
  const linked = await tx.sessionHand.findMany({
    where: { userId, handId: { in: candidates.map(r => r.handId!) } }, include: { session: true },
  })
  if (reported && linked.length < candidates.length) throw new SessionError(deletedSession)
  const groups = new Map(linked.map(h => [h.handId, h]))
  return pending.map(row => {
    const group = row.handId && row.isReplay && groups.get(row.handId)
    if (!group) return row
    const replay = row.replay as Prisma.JsonObject
    checkSeat(unpack(group.data), replay.hero)
    return { ...row, replay: { ...replay, session: replaySession(report(group.session)) } }
  })
}

// Imports from older releases have replays but no report.
export async function hasSession(tx: Tx, userId: string, id: string) {
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM "ImportSession" WHERE "userId" = ${userId} AND id = ${id})
      OR EXISTS (SELECT 1 FROM "Search" WHERE "userId" = ${userId} AND ${imported} AND ${sessionKey} = ${id}) AS found`
  return row.found
}

// Checked after a write under the account lock. Too much rolls it back.
async function checkStorage(tx: Tx, userId: string) {
  const [{ bytes }] = await tx.$queryRaw<{ bytes: number }[]>`
    SELECT ((SELECT coalesce(sum(octet_length(data) + 500), 0) FROM "SessionHand" WHERE "userId" = ${userId}) +
      (SELECT coalesce(sum(octet_length(payload)), 0) FROM "SessionUploadPart" WHERE "userId" = ${userId}))::float8 AS bytes`
  if (bytes > REPORT_BYTES) throw new SessionError(reportsFull)
}

// PokerNow logs name no currency. The one chosen for a ledger counts for the
// whole game, so hands that this file lacks follow. Dollars have no sign.
async function changeCurrency(tx: Tx, userId: string, id: string, unit: string) {
  const currency = unit === '$' ? null : unit
  const rows = await tx.sessionHand.findMany({ where: { userId, sessionId: id }, select: { handId: true, data: true } })
  const changed = rows.flatMap(({ handId, data }) => {
    const item = unpack(data)
    if (item.stats.cents !== true || (item.stats.currency ?? null) === currency) return []
    return [{ handId, data: pack({ ...item, handId, playedAt: null, stats: { ...item.stats, currency } }).toString('hex') }]
  })
  for (let i = 0; i < changed.length; i += 1000) await tx.$executeRaw`
    UPDATE "SessionHand" h SET data = decode(r.data, 'hex')
    FROM jsonb_to_recordset(${JSON.stringify(changed.slice(i, i + 1000))}::jsonb) AS r("handId" text, data text)
    WHERE h."userId" = ${userId} AND h."handId" = r."handId"`
  await tx.$executeRaw`
    UPDATE "Search" SET replay = replay || (SELECT jsonb_object_agg(key, value - 'currency' || ${JSON.stringify(currency ? { currency } : {})}::jsonb)
      FROM jsonb_each(replay) WHERE key IN ('setup', 'stats') AND jsonb_typeof(value) = 'object')
    WHERE "userId" = ${userId} AND ${imported} AND replay #>> '{session,id}' = ${id}
      AND replay #> '{setup,cents}' = 'true' AND replay #>> '{setup,currency}' IS DISTINCT FROM ${currency}`
  await tx.$executeRaw`
    UPDATE "Observation" SET unit = ${unit} WHERE "userId" = ${userId} AND ("sessionId" = ${id} OR ${id} = ANY(memberships))
      AND unit IS DISTINCT FROM ${unit} AND unit IS DISTINCT FROM 'chips'`
}

async function publish(tx: Tx, userId: string, batch: Batch, seats: Seats = { same: 0, moved: 0 }, last = true) {
  const incoming = new Map(batch.items.map(item => [item.handId, item]))
  const ids = Array.from(incoming.keys())
  const prior = await tx.sessionHand.findMany({ where: { userId, handId: { in: ids } } })
  const replays = ids.length ? await tx.$queryRaw<{ handId: string; sessionId: string; hero: number | null; players: number | null; playedAt: Date | null }[]>`
    SELECT "handId", ${sessionKey} AS "sessionId", replay->'hero' AS hero,
      coalesce(replay#>'{stats,players}', to_jsonb(jsonb_array_length(replay#>'{setup,seats}'))) AS players, "playedAt"
    FROM "Search" WHERE "userId" = ${userId} AND ${imported} AND "handId" IN (${Prisma.join(ids)})` : []
  // Count each deal once. A report row can be newer than its replay. Only a
  // recorded seat counts, statistics of old anonymous replays guessed one.
  const heroes = new Map<string, SavedSeat>(replays.map(r => [r.handId, r]))
  const reported = prior.map(r => ({ handId: r.handId, ...unpack(r.data) }))
  for (const { handId, stats } of reported) heroes.set(handId, { hero: stats.hero, players: stats.players })
  countSeats(seats, incoming, heroes)
  if (last) checkPlayer(seats)
  for (const row of reported) incoming.set(row.handId, keepCards(incoming.get(row.handId)!, row))
  // Player statistics can be saved before any hand, together with a ledger.
  // Entries with a report of their own are only joined by a hand, as above.
  const keys = batch.items.flatMap(i => i.observationKey ? [Buffer.from(i.observationKey, 'hex')] : [])
  const tables = keys.length ? await tx.$queryRaw<{ sessionId: string }[]>`
    SELECT DISTINCT k AS "sessionId" FROM "Observation" o, unnest(array_prepend(o."sessionId", o.memberships)) k
    WHERE o."userId" = ${userId} AND o."handKey" IN (${Prisma.join(keys)})
      AND NOT EXISTS (SELECT 1 FROM "ImportSession" s WHERE s."userId" = ${userId} AND s.id = k)` : []
  const matches = [...prior, ...replays, ...tables].map(r => r.sessionId)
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
  const changed = Array.from(incoming.values()).flatMap(item => {
    const { handId, playedAt } = item, data = pack(item)
    const old = stored.get(handId)
    const date = stamp(dates.get(handId) ?? null) ?? playedAt ?? null
    if (old && date === stamp(old.playedAt) && data.equals(old.data)) return []
    return [{ userId, handId, sessionId: id, data, playedAt: date }]
  })
  const replaced = changed.filter(r => stored.has(r.handId)).map(r => r.handId)
  if (replaced.length) await tx.sessionHand.deleteMany({ where: { userId, handId: { in: replaced } } })
  if (changed.length) await tx.sessionHand.createMany({ data: changed })
  // Saving the same hands again adds nothing and works even at the limit.
  const size = (row?: { data: Uint8Array }) => row ? row.data.length + 500 : 0
  if (changed.reduce((n, r) => n + size(r) - size(stored.get(r.handId)), 0) > 0) await checkStorage(tx, userId)
  if (replays.length) {
    const info = JSON.stringify(batch.items.map(({ handId, name, playedAt, observationKey, stats: { cents, currency } }) =>
      ({ handId, name, playedAt, observationKey, ...(cents === true && { money: { currency } }) })))
    // Rename a replay together with its report, unless the user chose the name.
    const renamed = Prisma.sql`h.name <> s.name AND s.name ~ '^Hand #[^ ]+$'`
    // The user can choose another currency for a game. Its replays follow the report.
    const relabeled = Prisma.sql`h.money IS NOT NULL AND s.replay #> '{setup,cents}' = 'true'
      AND s.replay #>> '{setup,currency}' IS DISTINCT FROM h.money->>'currency'`
    await tx.$executeRaw`
      UPDATE "Search" s SET "playedAt" = coalesce(s."playedAt", (h."playedAt")::timestamp),
        name = CASE WHEN ${renamed} THEN h.name ELSE s.name END,
        replay = s.replay || jsonb_build_object('session', ${JSON.stringify(replaySession(saved))}::jsonb)
          || jsonb_strip_nulls(jsonb_build_object(
            'playedAt', coalesce(s.replay->>'playedAt', h."playedAt"),
            'observationKey', coalesce(s.replay->>'observationKey', h."observationKey")))
          || CASE WHEN ${relabeled} THEN (SELECT jsonb_object_agg(key, value - 'currency' || h.money)
            FROM jsonb_each(s.replay) WHERE key IN ('setup', 'stats') AND jsonb_typeof(value) = 'object') ELSE '{}' END
      FROM jsonb_to_recordset(${info}::jsonb) AS h("handId" text, name text, "playedAt" text, "observationKey" text, money jsonb)
      WHERE s."userId" = ${userId} AND s."isReplay" AND s."handId" = h."handId"
        AND (s.replay->'session' IS DISTINCT FROM ${JSON.stringify(replaySession(saved))}::jsonb OR (${renamed}) OR (${relabeled})
          OR (s."playedAt" IS NULL AND h."playedAt" IS NOT NULL)
          OR (s.replay->>'observationKey' IS NULL AND h."observationKey" IS NOT NULL))`
  }
  if (last && batch.session.currency) await changeCurrency(tx, userId, id, batch.session.currency)
  return receipt(saved, hands, batch)
}

// Work in bounded groups to avoid loading a large history into memory.
// Every group is part of the same account transaction. A conflict in the
// very last deal rolls back all earlier writes, including replay relinking.
async function finishUpload(tx: Tx, userId: string, uploadId: string, batch: Batch) {
  const seen = new Set<string>()
  let after = -1
  let session = batch.session
  const seats: Seats = { same: 0, moved: 0 }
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
    const saved = await publish(tx, userId, { ...batch, items, session }, seats, last)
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
      if (!step.duplicate) {
        await tx.sessionUploadPart.create({
          data: { ...step.header, userId, payload: encodePart(batch.items) },
        })
        await checkStorage(tx, userId)
      }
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
      if (!summary?.complete) throw new SessionError(archiveConflict)
      const chosen = edit.keepFavorites === false ? scope : Prisma.sql`${scope} AND NOT favorite`
      // A deal without the user never gets a report row, so its replay can go.
      // Keep a hand of the user's own if the report lacks its result.
      await tx.$executeRaw`DELETE FROM "Search" s WHERE ${chosen} AND (
        replay->'hero' = 'null'::jsonb OR EXISTS (
          SELECT 1 FROM "SessionHand" h WHERE h."userId" = s."userId" AND h."sessionId" = ${id}
            AND h."handId" = s."handId"))`
      const [{ kept }] = await tx.$queryRaw<{ kept: number }[]>`
        SELECT count(*)::int AS kept FROM "Search" WHERE ${chosen}`
      if (kept) return { success: true, kept }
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
      // Nothing left to delete is fine: the browser may repeat a request whose answer was lost.
      await tx.importSession.deleteMany({ where })
      await tx.$executeRaw`DELETE FROM "Search" WHERE ${scope}`
      await tx.ledgerEntry.deleteMany({ where: { userId, sessionId: id } })
      await tx.$executeRaw`
        DELETE FROM "Observation" WHERE "userId" = ${userId} AND "sessionId" = ${id}
          AND cardinality(array_remove(memberships, ${id})) = 0`
      await tx.$executeRaw`
        UPDATE "Observation" SET
          "sessionId" = CASE WHEN "sessionId" = ${id} THEN (array_remove(memberships, ${id}))[1] ELSE "sessionId" END,
          memberships = CASE WHEN "sessionId" = ${id} THEN (array_remove(memberships, ${id}))[2:]
            ELSE array_remove(memberships, ${id}) END
        WHERE ${linked}`
    }
    return { success: true }
  }, { timeout: 30000 })
}
