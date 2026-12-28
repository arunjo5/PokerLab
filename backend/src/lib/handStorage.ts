import { instant } from './bankroll'

// The session timestamp on older replays was often the upload date. Only
// use a dated hand or an explicit ledger/manual date resolved during import.
export function playedStamp(replay: unknown) {
  const date = (replay as { playedAt?: unknown } | null)?.playedAt
  return instant(date) ? { playedAt: new Date(date) } : {}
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

export const newestPlayed = [
  { playedAt: { sort: 'desc', nulls: 'last' } } as const,
  { createdAt: 'desc' } as const, { id: 'desc' } as const,
]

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

// Project names on read. Historical replays retain their original labels so
// separating two IDs later also separates the old opponent summaries.
type Directory = { id: string; name: string; refs: { ref: string }[] }[]
export function profileNames(profiles: Directory) {
  const counts = new Map<string, number>()
  for (const { name } of profiles) {
    const key = name.slice(0, 40)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const names = new Map<string, string>()
  for (const { name, id, refs } of profiles) {
    // Derived stats use 40-character keys. Keep namesakes distinct even
    // when they play at different tables.
    const label = counts.get(name.slice(0, 40)) === 1 ? name : name.slice(0, 31) + ' · ' + id.slice(-6)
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
    const key = typeof seat?.name === 'string' ? seat.name.trim().slice(0, 40) : ''
    if (key) labels.set(key, labels.has(key) || hidden.has(i) ? null : name?.slice(0, 40) ?? key)
    if (name && hidden.has(i)) labels.set(name.slice(0, 40), null)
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
