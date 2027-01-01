import { instant } from './bankroll'
import { validHand } from './library'
import { cutName } from './players'
import { validStats } from './statsValidation'
import { jsonLength } from './text'

// The session timestamp on older replays was often the upload date. Only
// use a dated hand or an explicit ledger/manual date resolved during import.
export function playedStamp(replay: unknown) {
  const date = (replay as { playedAt?: unknown } | null)?.playedAt
  return instant(date) ? { playedAt: new Date(date) } : {}
}

// Reports and backfills check statistics before storing them. Drop a record
// that fails here, so that Stats analyses the hand again.
export function checkedReplay(replay: unknown) {
  const stats = (replay as { stats?: unknown } | null)?.stats
  return stats && !validStats(stats) ? { ...(replay as object), stats: null } : replay ?? null
}

export function dated<T extends { createdAt: Date; playedAt?: Date | null }>(row: T) {
  return { ...row, importedAt: row.createdAt, playedAt: row.playedAt ?? null }
}

// A missing hero on a manual replay still permits legacy guesses. Roster
// imports with no selected seat must never attribute an opponent's reveal.
export function previewHero(replay: { hero?: unknown; heroAbsent?: unknown; roster?: unknown }) {
  const { hero, heroAbsent, roster } = replay
  return {
    hero: typeof hero === 'number' && Number.isInteger(hero) ? hero :
      hero === null || heroAbsent === true || Array.isArray(roster) ? null : undefined,
    heroAbsent: typeof heroAbsent === 'boolean' ? heroAbsent : undefined,
  }
}

// The library continues after these sort values, not after a row. The last
// hand may be deleted by then.
type Position = { id: string; createdAt: Date; playedAt: Date | null }
export const pageCursor = ({ id, createdAt, playedAt }: Position) =>
  [playedAt?.toISOString(), createdAt.toISOString(), id].join('_')

export function readCursor(cursor: string): Position | null {
  const [played, created, ...id] = cursor.split('_')
  if (!instant(created) || (played && !instant(played))) return null
  return { id: id.join('_'), createdAt: new Date(created), playedAt: played ? new Date(played) : null }
}

// Keep the historical seat labels in downloads but remove account-specific
// matching keys. Public archives should not link pseudonyms across tables.
export function publicHand<T extends { replay?: unknown; handId?: unknown }>(row: T) {
  if (!row.replay || typeof row.replay !== 'object' || Array.isArray(row.replay)) return row
  const { refs: _refs, observationKey: _key, hiddenOpponents: _hidden, ...replay } = row.replay as Record<string, unknown>
  const synthetic = typeof _key === 'string' && row.handId === 'pn:' + _key
  return { ...row, ...(synthetic && { handId: null }), replay }
}

type ReplayInput = {
  setup?: { seats?: { cards?: unknown[] }[]; bb?: number }
  board?: unknown[]
}

// Selected hands already contain the board and all known hole cards inside
// the replay. Store an empty player list only for an exact copy. A nonempty
// array of seats distinguishes this from an ordinary empty calculator save.
function mirror(value: unknown) {
  const replay = value as ReplayInput
  const seats = replay?.setup?.seats
  if (!Array.isArray(seats) || seats.length < 2 || seats.length > 10 || !Array.isArray(replay?.board)) return null
  const players = seats.map(s => Array.isArray(s?.cards) && s.cards.length === 2 ? { kind: 'hand', hand: s.cards } : null)
  return { players, board: replay.board }
}
export function compactImport<T extends { isReplay?: unknown; replay?: unknown; board?: unknown; players?: unknown }>(item: T) {
  const copy = item.isReplay ? mirror(item.replay) : null
  if (copy && JSON.stringify(item.players) === JSON.stringify(copy.players) &&
      JSON.stringify(item.board) === JSON.stringify(copy.board)) return { ...item, players: [], board: [] }
  return item
}

export function expandHand<T extends { isReplay?: boolean; replay?: unknown; players?: unknown; board?: unknown }>(row: T): T {
  if (!row.isReplay || !Array.isArray(row.players) || row.players.length || !Array.isArray(row.board) || row.board.length) return row
  const copy = mirror(row.replay)
  return copy ? { ...row, ...copy } : row
}

type Card = { v: string; s: string }
type Reading = {
  importVersion?: number; hero?: number | null; actions?: { seat?: number }[]; refs?: (string | null)[]; hiddenOpponents?: number[]
  setup?: { seats?: ({ name?: string; cards?: Card[] | null } | null)[] }
}
const holding = (seat?: { cards?: Card[] | null } | null) => (seat?.cards ?? []).map(c => c.v + c.s).sort().join()

// A later importer can read the same deal more exactly. Return what it read,
// unless the seats are in another order or a known card would be lost.
// Flags, hidden seats, player links and dates were added later and stay.
export function newerReading(stored: unknown, incoming: unknown) {
  const old = stored as Reading | null, next = incoming as Reading | null
  const before = old?.setup?.seats, after = next?.setup?.seats
  if (!old || !next || !Array.isArray(before) || !Array.isArray(after) || before.length !== after.length ||
      !((next.importVersion ?? 0) > (old.importVersion ?? 0)) || (old.hero != null && old.hero !== next.hero) ||
      old.actions?.at(-1)?.seat !== next.actions?.at(-1)?.seat ||
      before.some((seat, i) => holding(seat) && holding(seat) !== holding(after[i]))) return null
  const { session, playedAt, refs, observationKey, reviewFlags, flaggedAt, ...reading } = next as Record<string, unknown>
  // A nickname that the user made PokerLab forget must not come back.
  const forgotten = (i: number) => Array.isArray(old.hiddenOpponents) && old.hiddenOpponents.includes(i) && !old.refs?.[i]
  const seats = after.map((seat, i) => forgotten(i) ? { ...seat, name: before[i]?.name } : seat)
  return { ...reading, setup: { ...next.setup, seats } }
}

// Project names on read. Historical replays retain their original labels so
// separating two IDs later also separates the old opponent summaries.
type Directory = { id: string; name: string; refs: { ref: string }[] }[]
export function profileNames(profiles: Directory) {
  const counts = new Map<string, number>()
  for (const { name } of profiles) {
    const key = cutName(name, 40)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const names = new Map<string, string>()
  for (const { name, id, refs } of profiles) {
    // Derived stats use 40-character keys. Keep namesakes distinct even
    // when they play at different tables.
    const label = counts.get(cutName(name, 40)) === 1 ? name : cutName(name, 31) + ' · ' + id.slice(-6)
    for (const { ref } of refs) names.set(ref, label)
  }
  return names
}

type NamedReplay = {
  setup?: { seats?: { name?: string }[] }
  refs?: (string | null)[]
  hiddenOpponents?: number[]
  stats?: { opp?: Record<string, number[]> }
}
export function namedHand<T extends { replay?: unknown; playerNames?: unknown }>(row: T, names: Map<string, string>): T {
  const replay = row.replay as NamedReplay | null
  const seats = replay?.setup?.seats
  const refs = replay?.refs
  const hidden = new Set(Array.isArray(replay?.hiddenOpponents) ? replay.hiddenOpponents : [])
  const mappedRefs = names.size && Array.isArray(refs) && seats?.length === refs.length ? refs : []
  if (!replay || !Array.isArray(seats) || (!mappedRefs.length && !hidden.size)) return row
  const labels = new Map<string, string | null>()
  const mapped = seats.map((seat, i) => {
    const name = names.get(mappedRefs[i] ?? '')
    const key = typeof seat?.name === 'string' ? cutName(seat.name.trim(), 40) : ''
    // Without a profile, a seat must not add to a profile with the same nickname.
    const taken = !name && mappedRefs.length && Array.from(names.values()).some(n => cutName(n, 40) === key)
    const label = taken ? cutName(key, 29) + ' · unlinked' : name ? cutName(name, 40) : key
    if (key) labels.set(key, labels.has(key) || hidden.has(i) ? null : label)
    if (name && hidden.has(i)) labels.set(cutName(name, 40), null)
    return name && seat ? { ...seat, name } : seat
  })
  const data = { ...replay, setup: { ...replay.setup, seats: mapped } }
  const rates = replay?.stats?.opp
  if (rates && typeof rates === 'object' && !Array.isArray(rates)) {
    // An old per-name aggregate cannot be reliably attributed if two seats
    // shared a single name. Omit that bucket rather than guessing.
    // A backfill computed before a reset could arrive after it. Never
    // expose a hidden seat's rates even if those counters were stale.
    const opp = hidden.size === seats.length ? {} : Object.fromEntries(Object.entries(rates).flatMap(([key, values]) =>
      labels.get(key) === null ? [] : [[labels.get(key) ?? key, values]]))
    data.stats = { ...replay?.stats, opp }
  }
  const playerNames = Array.isArray(row.playerNames) ? row.playerNames.map((v, i) => names.get(mappedRefs[i] ?? '') ?? v) : row.playerNames
  return { ...row, replay: data, playerNames }
}

// Shared with Local Pro: what an import may contain, and what the library list shows.
const MAX_NAME = 200
const MAX_HAND_ID = 100
export const ROW_ID = /^[a-z0-9]{20,40}$/

export type HandInput = {
  handId?: unknown
  name?: unknown
  players?: unknown
  board?: unknown
  odds?: unknown
  playerNames?: unknown
  isReplay?: unknown
  replay?: unknown
  favorite?: unknown
}

export function invalidHand(it: HandInput): string | null {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return 'Invalid item'
  const { handId, name, players, board, odds, playerNames, replay } = it
  if (handId != null && (typeof handId !== 'string' || !handId || handId.length > MAX_HAND_ID)) return 'Invalid handId'
  const maxSeats = it.isReplay === true ? 10 : 9
  if (!Array.isArray(players) || players.length > maxSeats) return 'Invalid players'
  if (!Array.isArray(board) || board.length > 5) return 'Invalid board'
  if (typeof odds !== 'object' || odds === null || Array.isArray(odds)) return 'Invalid odds'
  if (name != null && (typeof name !== 'string' || name.length > MAX_NAME)) return 'Invalid name'
  if (
    playerNames != null &&
    (!Array.isArray(playerNames) ||
      playerNames.length > maxSeats ||
      playerNames.some((n: unknown) => n != null && (typeof n !== 'string' || n.length > 100)))
  ) {
    return 'Invalid playerNames'
  }
  if (
    jsonLength(players) > 16384 ||
    jsonLength(board) > 2048 ||
    jsonLength(odds) > 16384 ||
    (replay != null && jsonLength(replay) > 49152)
  ) {
    return 'Field too large'
  }
  return validHand({ players, board, odds, replay }) ? null : 'Invalid hand'
}

type Seat = { name?: string; pos?: string; cards?: unknown; sittingOut?: boolean; stack?: number }

// the drawer only previews a row: drop range key lists and replay action logs.
// Without a scenario the page rebuilds the hand from the players, so keep them.
export function slimRow(row: { players: unknown; replay: unknown; isReplay: boolean; scenario: string | null }) {
  const players = row.scenario && Array.isArray(row.players)
    ? row.players.map((p) =>
        p && typeof p === 'object' && (p as { kind?: string }).kind === 'range'
          ? { kind: 'range', rangeCount: Array.isArray((p as { range?: unknown[] }).range) ? (p as { range: unknown[] }).range.length : 0 }
          : p
      )
    : row.players
  let replay: unknown = null
  if (row.isReplay && row.replay && typeof row.replay === 'object') {
    const rep = row.replay as {
      setup?: { sb?: number; bb?: number; cents?: boolean; currency?: string; seats?: Seat[] }; board?: unknown[]; actions?: unknown[]
      hero?: number | null; heroAbsent?: boolean; roster?: unknown[]
    }
    const setup = rep.setup || {}
    replay = {
      slim: true,
      ...previewHero(rep),
      setup: {
        sb: setup.sb, bb: setup.bb, cents: setup.cents, currency: setup.currency,
        seats: (Array.isArray(setup.seats) ? setup.seats : []).map((s) => ({
          name: s?.name, pos: s?.pos, cards: s?.cards ?? null, ...((s?.sittingOut === true || s?.stack === 0) && { sittingOut: true }),
        })),
      },
      board: Array.isArray(rep.board) ? rep.board : [],
      actionCount: Array.isArray(rep.actions) ? rep.actions.length : 0,
    }
  }
  return { ...row, players, replay }
}
