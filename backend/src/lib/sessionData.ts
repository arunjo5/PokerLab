// Shared with Local Pro. A saved performance sample is independent of the
// optional, much larger replay. Personal measurements never carry opp data.
import { instant, validSession } from './bankroll'
import { validStats } from './statsValidation'
import { validRef } from './players'

export const SESSION_BYTES = 3_500_000
export const SESSION_PAGE = 500
export const personalFields = [
  'v', 'hero', 'pos', 'players', 'format', 'bb', 'cents', 'currency',
  'vpip', 'pfr', 'tbOpp', 'tb', 'flop', 'sd', 'wsd', 'agg', 'calls', 'net', 'pot',
]

export type Measurement = {
  handId: string; name: string | null; playedAt: string | null
  stats: Record<string, unknown> & { hero: number }; insight: unknown[] | null; observationKey?: string
}
type Metadata = { id: string; label: string; playedAt: string | null; importedAt: string }
export type Batch = {
  op: 'save'; session: Metadata; items: Measurement[]; uploadId?: string
  expected: number; offset: number; final: boolean
}
export type Report = Metadata & { expected: number; received: number; upload: string; complete: boolean }
export type SessionEdit =
  | { op: 'rename'; id: string; label: string }
  | { op: 'delete'; id: string; confirm: 'DELETE' }
  | { op: 'archive'; id: string; keepFavorites?: boolean }

export class SessionError extends Error {
  constructor(message: string, readonly status = 409) { super(message) }
}
export const archiveConflict = 'Reimport this session before archiving so all your statistics are preserved.'
export const ledgerConflict = 'Both imports have ledgers. Remove the duplicate ledger before combining these sessions.'
export const staleReview = 'The saved hands changed. Refresh the review to continue.'

const text = (s: unknown, max: number): s is string =>
  typeof s === 'string' && !!s.trim() && s.length <= max && !s.includes('\0')
export const validDeal = (s: unknown): s is string => text(s, 100)
const concrete = (s: unknown) => validSession(s) && !s.startsWith('day:')
const label = (s: unknown) => text(s, 100) && Array.from(s).every(c => c >= ' ')
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const bit = (v: unknown) => v === 0 || v === 1
const words = (v: unknown) => v === null || text(v, 200)
const streets = (v: unknown) => Array.isArray(v) && v.length === 4 && v.every(count)

function finding(row: unknown) {
  if (!Array.isArray(row) || row.length !== 4) return false
  const [rule, hit, frame, action] = row
  return ((count(rule) && rule < 8) || text(rule, 80)) && bit(hit) && count(frame) && words(action)
}

function grade(row: unknown) {
  if (!Array.isArray(row) || row.length !== 10) return false
  const [street, frame, points, loss, played, target, explanation, tier, limit, values] = row
  return count(street) && street < 4 && count(frame) &&
    (points === null || (count(points) && points <= 100)) &&
    (loss === null || (Number.isFinite(loss) && loss >= 0)) &&
    words(played) && words(target) && text(explanation, 2000) &&
    (tier === null || count(tier)) && (limit === null || count(limit)) &&
    (values === null || (Array.isArray(values) && values.every(v =>
      Array.isArray(v) && v.length === 3 && text(v[0], 100) && Number.isFinite(v[1]) && bit(v[2]))))
}

// Readers index the v1 tuples directly. Validate every nested entry before
// writing, so one malformed log cannot prevent loading an entire history.
function validInsight(v: unknown) {
  if (v === null) return true
  if (!Array.isArray(v) || v.length !== 10 || v[0] !== 1) return false
  const [, key, unknownPayout, decisions, aggressive, facts, grades, unknown, failed, priority] = v
  return (key === null || (typeof key === 'string' && /^[2-9TJQKA]{2}[so]?$/.test(key))) &&
    bit(unknownPayout) && streets(decisions) && streets(aggressive) &&
    Array.isArray(facts) && facts.every(finding) && Array.isArray(grades) && grades.every(grade) &&
    count(unknown) && count(failed) && Number.isFinite(priority) &&
    Buffer.byteLength(JSON.stringify(v)) <= 12 * 1024
}

function measurement(item: Measurement) {
  if (!item || Object.keys(item).some(k => !['handId', 'name', 'playedAt', 'stats', 'insight', 'observationKey'].includes(k)) ||
      !validDeal(item.handId) || (item.name != null && !text(item.name, 200)) ||
      (item.playedAt != null && !instant(item.playedAt)) ||
      (item.observationKey != null && !validRef(item.observationKey))) return false
  const { stats, insight } = item
  if (!stats || !Object.keys(stats).every(key => personalFields.includes(key)) ||
      !['format', 'currency', 'pos'].every(k => stats[k] == null || text(stats[k], 32)) ||
      !validStats(stats) || !Number.isInteger(stats.hero) || stats.hero < 0 || stats.hero > 9) return false
  return validInsight(insight)
}

export function sessionRequest(input: unknown): SessionEdit | Batch | { op: 'check'; handIds: string[] } {
  const body = input as ReturnType<typeof sessionRequest>
  if (body?.op === 'check' && Array.isArray(body.handIds) && body.handIds.length <= 1000 &&
      body.handIds.every(validDeal)) return body
  if (body?.op === 'save') {
    const { session, expected, items, final, offset = 0 } = body
    if (concrete(session?.id) && label(session.label) && instant(session.importedAt) &&
        (session.playedAt == null || instant(session.playedAt)) && Number.isInteger(expected) &&
        ((offset === 0 && final === true && body.uploadId === undefined) || concrete(body.uploadId)) &&
        expected > 0 && expected <= 2147483647 && Number.isInteger(offset) && offset >= 0 &&
        Array.isArray(items) && items.length <= SESSION_PAGE && (items.length || final) &&
        offset + items.length <= expected && typeof final === 'boolean' &&
        (!final || offset + items.length === expected) && items.every(measurement) &&
        new Set(items.map(i => i.handId)).size === items.length) return { ...body, offset }
  }
  if (body?.op === 'rename' && concrete(body.id) && label(body.label)) return { ...body, label: body.label.trim() }
  if (body?.op === 'archive' && concrete(body.id) &&
      (body.keepFavorites === undefined || typeof body.keepFavorites === 'boolean')) return body
  if (body?.op === 'delete' && concrete(body.id) && body.confirm === 'DELETE') return body
  throw new SessionError('Invalid session request.', 400)
}

export function checkSeat(item: Pick<Measurement, 'stats'>, hero: unknown) {
  if (typeof hero === 'number' && item.stats.hero !== hero) {
    throw new SessionError('This hand was saved for a different player. Select the original player or import as an observer.')
  }
}

// Stable source IDs take precedence. An older export with a random ID is
// identified by a shared deal, never by date, label, or a player's name.
export function sessionGroup(batch: Batch, matches: string[], reports: Report[]) {
  const ids = Array.from(new Set([batch.session.id, ...matches.filter(concrete)]))
  const existing = reports.filter(s => ids.includes(s.id))
    .sort((a, b) => a.importedAt.localeCompare(b.importedAt))
  const id = existing.find(s => s.id === batch.session.id)?.id ?? existing[0]?.id ?? batch.session.id
  return { id, others: ids.filter(k => k !== id), existing }
}

export function progress(batch: Batch, id: string, existing: Report[], hands: number): Report {
  const played = [batch.session.playedAt, ...batch.items.map(i => i.playedAt), ...existing.map(s => s.playedAt)]
  return {
    // An overlap may only become visible in a later batch. Keep the
    // earliest saved name and original import time even in that case.
    id, label: existing[0]?.label ?? batch.session.label.trim(),
    importedAt: existing[0]?.importedAt ?? batch.session.importedAt,
    playedAt: played.filter(Boolean).sort()[0] ?? null,
    expected: hands, received: hands, complete: true, upload: batch.session.importedAt,
  }
}

export function replaySession({ id, label, playedAt, importedAt }: Report) {
  return { id, label, at: playedAt, playedAt, importedAt }
}
export function publicSession(r: Report) {
  return { ...replaySession(r), expected: r.expected, complete: r.complete }
}
export function receipt(report: Report, hands: number, batch: Batch) {
  const { id, label, complete } = report
  return { id, label, hands, complete, ...(label !== batch.session.label && { priorLabel: batch.session.label }) }
}

type Aggregate = {
  id: string; label: string | null; playedAt: string | null; importedAt: string | null
  replays: number; favorites: number; ledger: boolean; observations: number
}
export type SessionPart = Partial<Aggregate> & { id: string }
type Summary = Aggregate & { hands: number; complete: boolean; expected: number; legacy: boolean }

// Legacy replays, old ledger-only saves and observed tables are still
// discoverable even if the user never stored a personal report.
export function sessionIndex(parts: SessionPart[], reports: (Report & { hands: number })[]) {
  const rows = new Map<string, Summary>()
  for (const part of parts) {
    const prior = rows.get(part.id)
    const replays = prior?.replays || part.replays || 0
    rows.set(part.id, {
      id: part.id, label: prior?.label || part.label || null, playedAt: prior?.playedAt || part.playedAt || null,
      importedAt: prior?.importedAt || part.importedAt || null, hands: replays, replays,
      favorites: prior?.favorites || part.favorites || 0, ledger: !!(prior?.ledger || part.ledger),
      observations: prior?.observations || part.observations || 0, legacy: true, complete: true, expected: replays,
    })
  }
  for (const report of reports) {
    const prior = rows.get(report.id)
    rows.set(report.id, {
      ...publicSession(report), hands: report.hands, legacy: false,
      replays: prior?.replays || 0, favorites: prior?.favorites || 0,
      ledger: !!prior?.ledger, observations: prior?.observations || 0,
    })
  }
  return { sessions: Array.from(rows.values(), row => ({ ...row, at: row.playedAt }))
    .sort((a, b) => (b.playedAt || '').localeCompare(a.playedAt || '') ||
      (b.importedAt || '').localeCompare(a.importedAt || '') || b.id.localeCompare(a.id)) }
}

export function publicMeasurement({ observationKey: _ref, handId, ...item }: Measurement) {
  return { ...item, handId: /^pn:[a-f0-9]{64}$/.test(handId) ? null : handId }
}
