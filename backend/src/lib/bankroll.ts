// Shared by the account API and the isolated Local Pro fixture. Amounts are
// integer hundredths for money and whole units for chips. No raw logs or IDs.
export const LEDGER_BYTES = 128 * 1024
export const LEDGER_PAGE = 24
// One entry per played session. No real player gets near this.
export const LEDGER_MAX = 5000
export const validKey = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{32,64}$/.test(v)
export const validSession = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:[a-zA-Z0-9_-]{1,100}|day:\d{4}-\d\d-\d\d)$/.test(v)
// Postgres has no year 0000.
export const instant = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 24 && !v.startsWith('0000') &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v

type Summary = {
  label: string; unit: string; hero: string; start: string | null; end: string | null; minutes: number | null
  buyIn: number; buyOut: number; stack: number; net: number; opponents: { name: string; net: number }[]
}
export type LedgerRecord = Summary & { key: string; sessionId: string | null }

function fields(v: unknown, names: string[]): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length === names.length && names.every(name => Object.hasOwn(v, name))
}

const amount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= 1e12
const text = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && v.length <= max && !v.includes('\0')

export const currencies = ['$', '€', '£', '¥']
export function validRecord(v: unknown): v is LedgerRecord {
  if (!fields(v, ['key', 'sessionId', 'hero', 'label', 'unit', 'start', 'end', 'minutes',
    'buyIn', 'buyOut', 'stack', 'net', 'opponents'])) return false
  const { start, end, minutes, buyIn, buyOut, stack, net } = v
  if (!validKey(v.key) || (v.sessionId !== null && !validSession(v.sessionId)) ||
      !text(v.label, 100) || !text(v.hero, 80) || typeof v.unit !== 'string' ||
      ![...currencies, 'chips'].includes(v.unit)) return false
  if ((start !== null && !instant(start)) || (end !== null && !instant(end)) ||
      (start && end && end < start)) return false
  if (minutes !== null && (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0 ||
      !start || !end || minutes > (Date.parse(end) - Date.parse(start)) / 60000 + 1)) return false
  if (!amount(buyIn) || !amount(buyOut) || !amount(stack) || !amount(net) ||
      buyIn < 0 || buyOut < 0 || stack < 0 || buyOut + stack - buyIn !== net) return false
  return Array.isArray(v.opponents) && v.opponents.length <= 500 &&
    v.opponents.every(row => fields(row, ['name', 'net']) && text(row.name, 80) && amount(row.net))
}

export function validSave(v: unknown): v is { record: LedgerRecord; version: string | null } {
  return fields(v, ['record', 'version']) && validRecord(v.record) && (v.version === null || instant(v.version))
}

export function validDelete(v: unknown): v is { key: string; version: string } {
  return fields(v, ['key', 'version']) && validKey(v.key) && instant(v.version)
}

export const conflict = 'This ledger or session has already been saved or changed. Refresh Bankroll and check the existing entry.'

export function olderLedger(prior: { end?: string | null; stack?: number; buyIn: number }, next: Summary) {
  // Buy-ins only grow during a game, so a larger total is the later export.
  if (next.buyIn > prior.buyIn) return false
  return prior.stack === 0 && !!prior.end && (!next.end || next.stack > 0 || next.end < prior.end)
}
export const bankrollFull = 'Your bankroll already holds 5,000 entries. Remove an older ledger before adding another.'
export const superseded = 'A completed ledger with a later or final result is already saved. Keep it or remove it before replacing it.'
