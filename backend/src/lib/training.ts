// Shared with the local Pro fixture. Keep this module independent of runtime
// database and auth code. Only bounded metrics and exercise references persist.
import type { Prisma } from '@prisma/client'
import { instant } from './bankroll'

export const TRAINING_PAGE = 50
export const BANK_PAGE = 500
export const FREE_DAILY = 20
export const FREE_BANK = 25
export const FREE_HISTORY = 5
export const FREE_REPORTS = 1000 // stored for a later upgrade, not shown
export const FREE_PICKS = 5
export const MAX_TRAINING_BODY = 256 * 1024

const exercises = ['preflop', 'equity', 'odds', 'river', 'sizing', 'ranges', 'exploit', 'texture', 'personal']
const mixed = ['mistakes', 'daily']
const modes = [...exercises, ...mixed]
const decisions = [
  'equity-range', 'equity-hand', 'odds', 'texture', 'ranges', 'sizing', 'unraised', 'bb-defense', 'raised', 'vs-3bet', 'vs-limp',
  'flop-facing', 'flop-bet', 'turn-facing', 'turn-bet', 'river-facing', 'river-bet',
]
const proModes = ['sizing', 'ranges', 'exploit', 'texture']
type Reservation = { mode: string; count: number; custom: boolean }
type Summary = Prisma.InputJsonObject & {
  id: string; mode: string; at: string; count: number; byMode?: { label: string; count: number }[]
}
type DrillConfig = {
  difficulty: string; seats: number; stack: number; position: string; street: string
  decision: string; profile: string; rates: { fold: number; raise: number; bet: number }
}
export type BankItem = Prisma.InputJsonObject & {
  key: string; mode: string; due: string; ref: { handId?: string; config?: DrillConfig }
}
type Change = { key: string; item: BankItem | null }
export type TrainingOperation =
  | ({ op: 'start'; id: string } & Reservation)
  | { op: 'finish'; id: string; summary: Summary; changes: Change[] }
  | { op: 'remove'; key: string }

export const requiresPro = (r: Reservation) =>
  r.custom || proModes.includes(r.mode) || (r.mode === 'personal' && r.count > FREE_PICKS) ||
  (r.mode === 'river' && r.count > 1)
export const sameReservation = (a: Reservation, b: Reservation) =>
  a.mode === b.mode && a.count === b.count && a.custom === b.custom

// Daily practice reserves the same allowance as standalone exercises. Its
// breakdown also covers correct answers that never enter the mistake bank.
export function freeDaily(summary: Summary) {
  return summary.byMode?.every(({ label, count }) => !requiresPro({ mode: label, count, custom: false }))
}

// Match the default generators in frontend/src/training.js, including when
// several different exercise types are submitted under a single mistakes run.
export function freeExercise({ mode, ref }: BankItem) {
  if (mode === 'personal') return true
  const { config } = ref
  if (!config || proModes.includes(mode)) return false
  const street = mode === 'preflop' || mode === 'river' ? mode : 'any'
  return config.difficulty === 'basic' && config.seats === (mode === 'preflop' ? 6 : 2) &&
    config.position === 'any' && config.stack === 100 && config.street === street &&
    config.decision === 'any' && config.profile === 'balanced' &&
    config.rates.fold === 45 && config.rates.raise === 10 && config.rates.bet === 50
}

export function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)
}

function key(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_:.-]{1,160}$/.test(value)
}

// Both lists page independently. A null position means that list has ended.
// It holds the date and ID of the last row, because the row itself may be gone.
type Position = [at: string, id: string]
type Cursor = { history?: Position | null; bank?: Position | null }
const position = (value: unknown, valid: (id: unknown) => boolean) =>
  value === null || (Array.isArray(value) && value.length === 2 && instant(value[0]) && valid(value[1]))

export function nextCursor(history: Position | null, bank: Position | null) {
  return history || bank ? Buffer.from(JSON.stringify([history, bank])).toString('base64url') : null
}

export function readCursor(value: string | null): Cursor | null {
  if (value === null) return {}
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(value)) return null
  try {
    const data = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (!Array.isArray(data) || data.length !== 2) return null
    const [history, bank] = data
    if (!position(history, validId) || !position(bank, key) || (!history && !bank)) return null
    return { history, bank }
  } catch {
    return null
  }
}

function shape(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every(field => Object.prototype.hasOwnProperty.call(value, field))
}

function text(value: unknown, length: number) {
  return typeof value === 'string' && value.length <= length &&
    !Array.from(value).some(ch => ch.charCodeAt(0) < 32)
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function oneOf(value: unknown, options: string[]): value is string {
  return typeof value === 'string' && options.includes(value)
}

function date(value: unknown) {
  return typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
}

function scores(row: Record<string, unknown>, max: number): row is Record<string, unknown> & { count: number } {
  return integer(row.count, 1, max) && integer(row.graded, 0, row.count) && integer(row.correct, 0, row.graded)
}

function metrics(row: Record<string, unknown>, count: number) {
  return integer(row.ms, 0, 31 * 86400000) && integer(row.solved, 0, count) &&
    typeof row.evLoss === 'number' && row.evLoss >= 0 && row.evLoss <= 10_000_000
}

function groups(value: unknown, max: number) {
  const basic = ['label', 'count', 'graded', 'correct']
  const detailed = [...basic, 'ms', 'review', 'evLoss', 'solved']
  return Array.isArray(value) && value.length <= max && value.every(row => {
    if (!shape(row, basic) && !shape(row, detailed)) return false
    if (!text(row.label, 32) || !scores(row, max)) return false
    return !('review' in row) || (integer(row.review, 0, row.count) && metrics(row, row.count))
  })
}

function breakdown(rows: unknown, labels: string[], total: Record<string, unknown> & { count: number }) {
  if (!Array.isArray(rows) || rows.length > labels.length || !groups(rows, total.count)) return false
  const seen = new Set<string>()
  for (const row of rows) {
    if (!oneOf(row.label, labels) || seen.has(row.label) || !('review' in row)) return false
    seen.add(row.label)
  }
  // Group losses and the total are independently rounded to four decimals.
  const loss = rows.reduce((sum, row) => sum + row.evLoss, 0)
  if (Math.abs(loss - Number(total.evLoss)) > rows.length * 0.0001) return false
  return ['count', 'graded', 'correct', 'ms', 'solved'].every(field =>
    rows.reduce((sum, row) => sum + row[field], 0) === total[field])
}

function summary(value: unknown, id: string): value is Summary {
  const fields = ['id', 'mode', 'at', 'count', 'graded', 'correct', 'ms', 'evLoss', 'solved',
    'byStreet', 'byPosition', 'weakest']
  // Previous clients may finish existing runs without the new progress fields.
  if (!shape(value, fields) && !shape(value, [...fields, 'byMode', 'byDecision', 'reviews'])) return false
  if (value.id !== id || !oneOf(value.mode, modes) || !date(value.at) || !scores(value, 100) ||
    !metrics(value, value.count) || !groups(value.byStreet, value.count) ||
    !groups(value.byPosition, value.count) || !text(value.weakest, 60)) return false
  if (!('byMode' in value)) return value.mode !== 'daily'
  const { reviews } = value
  return shape(reviews, ['recurring', 'resolved']) &&
    integer(reviews.recurring, 0, value.count) && integer(reviews.resolved, 0, value.count - reviews.recurring) &&
    breakdown(value.byMode, mixed.includes(value.mode) ? exercises : [value.mode], value) &&
    breakdown(value.byDecision, decisions, value)
}

function config(value: unknown) {
  if (!shape(value, ['difficulty', 'seats', 'stack', 'position', 'street', 'decision', 'profile', 'rates'])) return false
  const { rates } = value
  return oneOf(value.difficulty, ['basic', 'intermediate', 'advanced']) &&
    (integer(value.seats, 2, 6) || value.seats === 9) &&
    typeof value.stack === 'number' && value.stack >= 5 && value.stack <= 500 &&
    text(value.position, 12) && oneOf(value.street, ['any', 'preflop', 'flop', 'turn', 'river']) &&
    text(value.decision, 20) && text(value.profile, 24) && shape(rates, ['fold', 'raise', 'bet']) &&
    Object.values(rates).every(rate => integer(rate, 0, 100))
}

function bankItem(value: unknown, expectedKey: string, mode: string): value is BankItem {
  if (!shape(value, ['key', 'mode', 'title', 'reason', 'due', 'stage', 'ref']) ||
      value.key !== expectedKey || !oneOf(value.mode, exercises) ||
      (!mixed.includes(mode) && value.mode !== mode) || !text(value.title, 100) ||
      !oneOf(value.reason, ['incorrect', 'ev', 'bookmark', 'unsure']) ||
      !date(value.due) || !integer(value.stage, 0, 10)) return false
  const { ref } = value
  if (value.mode === 'personal') {
    return shape(ref, ['handId', 'hero', 'frame']) && validId(ref.handId) &&
      integer(ref.hero, 0, 9) && integer(ref.frame, 0, 1024)
  }
  return shape(ref, ['seed', 'index', 'config']) && key(ref.seed) && ref.seed.length <= 100 &&
    integer(ref.index, 0, 99) && config(ref.config)
}

export function validOperation(value: unknown): value is TrainingOperation {
  if (shape(value, ['op', 'key'])) return value.op === 'remove' && key(value.key)
  if (shape(value, ['op', 'id', 'mode', 'count', 'custom'])) {
    return value.op === 'start' && validId(value.id) && oneOf(value.mode, modes) &&
      integer(value.count, 1, 100) && typeof value.custom === 'boolean'
  }
  if (!shape(value, ['op', 'id', 'summary', 'changes']) || value.op !== 'finish' ||
      !validId(value.id) || !summary(value.summary, value.id)) return false
  const { changes, summary: metrics } = value
  if (!Array.isArray(changes) || changes.length > metrics.count) return false
  const keys = new Set<string>()
  const available = new Map(metrics.byMode?.map(row => [row.label, row.count]))
  for (const change of changes) {
    if (!shape(change, ['key', 'item']) || !key(change.key) || keys.has(change.key) ||
        (change.item !== null && !bankItem(change.item, change.key, metrics.mode))) return false
    if (metrics.byMode && change.item) {
      const mode = change.item.mode
      const left = available.get(mode) || 0
      if (!left) return false
      available.set(mode, left - 1)
    }
    keys.add(change.key)
  }
  return true
}
