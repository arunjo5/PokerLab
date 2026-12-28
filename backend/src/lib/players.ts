// Shared with the isolated developer fixture. There is no global dictionary
// of people. Each account controls its own names, links and tracking choices.
import { randomUUID } from 'node:crypto'
import { instant, validSession } from './bankroll'

export const PLAYER_BYTES = 1024 * 1024
export const PAGE_HANDS = 500
const FREE_TRACKED = 3
type Identity = { ref: string; aliases: string[]; slot: number }
export type Profile = { id: string; name: string; isSelf: boolean; tracked: boolean; refs: Identity[] }
export type ObservationInput = {
  handKey: string; sessionId: string; playedAt: string | null; format: string; unit?: string | null
  seats: { ref: string; stats: number[] }[]
}
export class PlayerError extends Error {
  status: number
  constructor(message: string, status = 400, readonly code?: string, readonly cap?: number) {
    super(message)
    this.status = status
  }
}
export function observationBudget(value: string | undefined) {
  if (value == null || !value.trim()) return null
  const limit = Number(value)
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new PlayerError('Observation storage is misconfigured. Your session can still be screened.', 503)
  }
  return limit
}
export function observationFull(cap: number): never {
  throw new PlayerError('This batch would exceed your table history limit. Your saved history is unchanged and you can still review this session.',
    409, 'observation_limit', cap)
}
const invalid = (): never => { throw new PlayerError('Invalid player request.') }
export const collision = (): never => {
  throw new PlayerError('These IDs sat in the same hand. Keep them on separate profiles.', 409)
}
export function validRef(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}
function record(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => fields.includes(key))
}
function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)) return invalid()
  return value.normalize('NFC').trim()
}
export function directoryResponse(profiles: Profile[], pro: boolean) {
  let remaining = FREE_TRACKED
  return {
    limit: pro ? null : FREE_TRACKED,
    profiles: profiles.map(({ refs, tracked, ...profile }) => ({
      ...profile, tracked: !profile.isSelf && tracked && (pro || remaining-- > 0),
      refs: refs.map(({ ref, aliases }) => ({ ref, aliases })),
    })),
  }
}
export function seatAssignments(profiles: Profile[]) {
  return new Map(profiles.flatMap(p => p.refs.map(r => [r.ref, { id: p.id, slot: r.slot }] as const)))
}
// Any two IDs seated together must belong to different profiles, even after
// merging or changing which player represents the owner of this account.
export function checkSeats(refs: string[], assignments: ReturnType<typeof seatAssignments>) {
  const seen = new Set<string>()
  for (const ref of refs) {
    const seat = assignments.get(ref)
    if (!seat) throw new PlayerError('Assign each player before saving table observations.', 409)
    if (seen.has(seat.id)) collision()
    seen.add(seat.id)
  }
}
// The directory and the counters must be updated in one transaction. Resolve
// the affected seats from this account's directory before removing any IDs.
export function resetPlan(current: Profile[], command: unknown) {
  if (!record(command, ['op', 'profileId', 'confirmation'])) return null
  const all = command.op === 'resetAll'
  if (!all && command.op !== 'resetStats' && command.op !== 'deleteOpponent') return null
  if (all && (command.confirmation !== 'RESET' || command.profileId !== undefined)) return invalid()
  const people = current.filter(p => !p.isSelf && (all || p.id === command.profileId))
  if (!all && people.length !== 1) throw new PlayerError('Choose an opponent to update.', 404)
  const ids = people.flatMap(p => p.refs)
  const kept = command.op === 'resetStats' ? current : current.filter(p => p.isSelf || (!all && p.id !== command.profileId))
  return { all, kept, refs: new Set(ids.map(r => r.ref)), slots: new Set(ids.map(r => r.slot)) }
}
export type ResetPlan = NonNullable<ReturnType<typeof resetPlan>>

// Forgetting a personal ID is different from splitting an opponent profile.
// Never create a second player, transfer counters, or guess by nickname.
export function identityPlan(current: Profile[], command: unknown) {
  if (!record(command, ['op', 'profileId', 'confirmation', 'ref']) ||
      typeof command.profileId !== 'string' || !command.profileId) return invalid()
  if (command.op === 'resetIdentity') {
    if (command.confirmation !== 'RESET IDENTITY' || 'ref' in command) return invalid()
  } else if (command.op === 'unlinkSelf') {
    if (!validRef(command.ref) || 'confirmation' in command) return invalid()
  } else return invalid()

  const self = current.find(p => p.isSelf && p.id === command.profileId)
  if (!self) throw new PlayerError('Your player profile was not found. Refresh and try again.', 404)
  const ids = self.refs.filter(r => command.op === 'resetIdentity' || r.ref === command.ref)
  if (!ids.length) throw new PlayerError('That ID is no longer linked to you. Refresh and try again.', 409)
  const refs = new Set(ids.map(r => r.ref))
  const remaining = self.refs.filter(r => !refs.has(r.ref))
  const kept = current.flatMap(p => p !== self ? [p] : remaining.length ? [{ ...p, refs: remaining }] : [])
  return { all: false, kept, refs, slots: new Set(ids.map(r => r.slot)), reserved: new Set(kept.map(p => p.name)) }
}

type ReplayIdentity = {
  hero?: number | null
  refs?: (string | null)[]; setup?: { seats?: { name?: string }[] }; hiddenOpponents?: number[]
  stats?: { opp?: Record<string, number[]> }
}

// Preserve seat indexes and the explicit hero for historical hand results.
// Hidden seats cannot resurface as anonymous opponents in replay analytics.
export function forgetReplayIdentity<T extends { replay?: unknown; playerNames?: unknown }>(
  row: T, reset: ReturnType<typeof identityPlan>,
): T {
  const replay = row.replay as ReplayIdentity | null
  if (!Array.isArray(replay?.refs)) return row
  const forgotten = new Set<number>()
  const refs = replay.refs.map((ref, i) => {
    if (!ref || !reset.refs.has(ref)) return ref
    forgotten.add(i)
    return null
  })
  if (!forgotten.size) return row
  const hidden = new Set(Array.isArray(replay.hiddenOpponents) ? replay.hiddenOpponents : [])
  forgotten.forEach(i => hidden.add(i))
  const data = { ...replay, refs, hiddenOpponents: Array.from(hidden) }
  // Legacy river stats are keyed by display name. An anonymous label must
  // not collide with another seat's original name or current profile name.
  const labels = new Set<string>(), occupied = new Set<string>()
  const remember = (name: unknown, i: number) => {
    if (typeof name === 'string') (forgotten.has(i) ? labels : occupied).add(name.trim().slice(0, 40))
  }
  if (Array.isArray(replay.setup?.seats)) replay.setup.seats.forEach((seat, i) => remember(seat?.name, i))
  if (Array.isArray(row.playerNames)) row.playerNames.forEach(remember)
  const replacements = new Map<number, string>()
  const taken = (name: string) => occupied.has(name) || reset.reserved.has(name)
  forgotten.forEach(i => {
    const base = `Player ${i + 1}`
    let name = replay.hero === i ? 'You' : base
    if (taken(name)) name = base
    for (let suffix = 2; taken(name); suffix++) name = base + ' (' + suffix + ')'
    occupied.add(name)
    replacements.set(i, name)
  })
  if (Array.isArray(replay.setup?.seats)) {
    const seats = replay.setup.seats.map((seat, i) =>
      forgotten.has(i) && seat ? { ...seat, name: replacements.get(i) } : seat)
    data.setup = { ...replay.setup, seats }
  }
  const playerNames = Array.isArray(row.playerNames) ?
    row.playerNames.map((name, i) => replacements.get(i) ?? name) : row.playerNames
  const opp = replay.stats?.opp
  if (opp && typeof opp === 'object' && !Array.isArray(opp)) {
    data.stats = { ...replay.stats, opp: Object.fromEntries(Object.entries(opp).filter(([key]) => !labels.has(key))) }
  }
  return { ...row, replay: data, playerNames }
}

// Saved replays remain playable. Exclude reset seats from derived opponent
// reads, including legacy, per-name river counters used by the solver.
export function hiddenSeats(replay: ReplayIdentity, reset: ResetPlan) {
  const seats = replay.setup?.seats
  if (!Array.isArray(seats)) return null
  const hidden = new Set(Array.isArray(replay.hiddenOpponents) ? replay.hiddenOpponents : [])
  const labels: string[] = []
  seats.forEach((seat, i) => {
    if (!reset.all && !reset.refs.has(replay.refs?.[i] ?? '')) return
    hidden.add(i)
    if (typeof seat?.name === 'string') labels.push(seat.name.trim().slice(0, 40))
  })
  return hidden.size ? { hidden: Array.from(hidden), labels } : null
}
export function editDirectory(current: Profile[], command: unknown, pro: boolean) {
  const reset = resetPlan(current, command)
  if (reset) return reset.kept
  if (!record(command, ['op','name','players','profileId','sourceId','tracked','ref','isSelf','aliases','group','sameHand'])) return invalid()
  const profiles = structuredClone(current)
  // A downgrade keeps the former archive. Only the first three tracked
  // opponents remain available until the owner makes another selection.
  if (!pro) {
    const visible = directoryResponse(profiles, false)
    profiles.forEach((p, i) => { p.tracked = visible.profiles[i].tracked })
  }
  const find = (id: unknown) => {
    const profile = profiles.find(p => p.id === id)
    if (!profile) throw new PlayerError('Player profile not found. Refresh and try again.', 404)
    return profile
  }
  const canTrack = () => pro || profiles.filter(p => p.tracked).length < FREE_TRACKED
  const create = (name: string, isSelf: boolean) => {
    const p: Profile = { id: randomUUID(), name, isSelf, tracked: !isSelf && canTrack(), refs: [] }
    profiles.push(p)
    return p
  }
  const remove = (p: Profile) => { profiles.splice(profiles.indexOf(p), 1) }
  if (command.op === 'identify' || command.op === 'link') {
    const input = command.op === 'identify' ? command.players : [command]
    if (!Array.isArray(input) || !input.length || input.length > 512) return invalid()
    const groups = new Map<string, Profile>()
    const seen = new Set<string>()
    const byRef = new Map(profiles.flatMap(p => p.refs.map(r => [r.ref, p] as const)))
    // Deletion leaves gaps. A live slot must never be reassigned.
    let next = profiles.flatMap(p => p.refs).reduce((n, ref) => Math.max(n, ref.slot + 1), 0)
    for (const entry of input) {
      if (!record(entry, ['op','ref','name','aliases','isSelf','profileId','group']) ||
          !validRef(entry.ref) || seen.has(entry.ref) ||
          (entry.isSelf != null && typeof entry.isSelf !== 'boolean') ||
          (entry.group != null && !validRef(entry.group)) ||
          !Array.isArray(entry.aliases) || entry.aliases.length > 100) return invalid()
      const { ref } = entry
      seen.add(ref)
      const aliases = entry.aliases.map(label)
      const name = entry.name == null ? aliases[0] : label(entry.name)
      const old = byRef.get(ref)
      const identity = old?.refs.find(x => x.ref === ref) || { ref, aliases: [], slot: next++ }
      const self = profiles.find(p => p.isSelf)
      const grouped = entry.group ? groups.get(entry.group) : undefined
      const explicit = entry.profileId != null ? find(entry.profileId) : undefined
      let target = explicit || grouped || (entry.isSelf && self) || old
      if (!target) {
        if (!name) return invalid()
        target = create(name, !!entry.isSelf)
      }
      if (grouped && grouped !== target) return invalid()
      if (entry.isSelf) {
        if (self && target !== self) throw new PlayerError('Merge with your existing profile to add another ID.', 409)
        target.isSelf = true
        target.tracked = false
      }
      if (entry.group) groups.set(entry.group, target)
      if (old && old !== target) {
        if (old.isSelf) throw new PlayerError('Unlink this ID from your profile first.', 409)
        old.refs = old.refs.filter(r => r.ref !== ref)
        if (!old.refs.length) remove(old)
      }
      if (old !== target) target.refs.push(identity)
      // A nickname observed later must never replace a name the owner chose.
      identity.aliases = Array.from(new Set([...identity.aliases, ...aliases])).slice(-32)
      byRef.set(ref, target)
    }
    if (command.sameHand != null) {
      if (!Array.isArray(command.sameHand) || command.sameHand.length > 10000) return invalid()
      const assignments = seatAssignments(profiles)
      for (const ids of command.sameHand) {
        if (!Array.isArray(ids) || ids.length > 10 || !ids.every(validRef)) return invalid()
        checkSeats(ids, assignments)
      }
    }
  } else {
    const p = find(command.profileId)
    if (command.op === 'rename') {
      p.name = label(command.name)
    } else if (command.op === 'merge') {
      const source = find(command.sourceId)
      if (source === p) return invalid()
      p.refs.push(...source.refs)
      p.isSelf ||= source.isSelf
      p.tracked = !p.isSelf && (p.tracked || source.tracked)
      remove(source)
    } else if (command.op === 'unlink') {
      const index = p.refs.findIndex(r => r.ref === command.ref)
      if (index < 0 || p.refs.length < 2) throw new PlayerError('Choose an ID from a linked profile to separate.', 409)
      const [ref] = p.refs.splice(index, 1)
      const name = command.name == null ? ref.aliases.at(-1) || p.name : label(command.name)
      create(name, false).refs.push(ref)
    } else if (command.op === 'track' && typeof command.tracked === 'boolean' && !p.isSelf) {
      if (!p.tracked && command.tracked && !canTrack()) throw new PlayerError('Untrack a player first. Free tracks three opponents.', 409)
      p.tracked = command.tracked
    } else return invalid()
  }
  if (Buffer.byteLength(JSON.stringify(profiles)) > PLAYER_BYTES) throw new PlayerError('Player directory is too large.', 413)
  return profiles
}

export function observationInputs(body: unknown): ObservationInput[] {
  if (!record(body, ['hands']) || !Array.isArray(body.hands) || !body.hands.length || body.hands.length > 250) return invalid()
  for (const hand of body.hands) {
    if (!record(hand, ['handKey','sessionId','playedAt','format','unit','seats']) || !validRef(hand.handKey) ||
        !validSession(hand.sessionId) || !(hand.playedAt === null || instant(hand.playedAt)) ||
        typeof hand.format !== 'string' || !['heads-up','short-handed','full-ring'].includes(hand.format) ||
        (hand.unit != null && (typeof hand.unit !== 'string' || !['$','€','£','¥','chips'].includes(hand.unit))) ||
        !Array.isArray(hand.seats) || hand.seats.length < 2 || hand.seats.length > 10) return invalid()
    for (const seat of hand.seats) {
      if (!record(seat, ['ref','stats']) || !validRef(seat.ref) || !Array.isArray(seat.stats) ||
          seat.stats.length > 24 || !seat.stats.every(v => Number.isInteger(v) && v >= 0 && v <= 100000)) return invalid()
    }
  }
  return body.hands
}
