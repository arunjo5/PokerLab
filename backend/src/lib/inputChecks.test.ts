// Every check gets a valid request, and then each copy of it in which one value, at any
// depth, is wrong, missing or unknown. A test names the few changes that may pass.
import { expect, it } from 'vitest'
import { instant, olderLedger, validDelete, validRecord, validSave } from './bankroll'
import { editDirectory, observationInputs, PlayerError } from './players'
import { SessionError, sessionRequest } from './sessionData'
import { freeDaily, freeExercise, nextCursor, readCursor, validOperation } from './training'

type Check = (value: any) => unknown
const junk = [null, {}, [], true, -1, 1.5, 1e15, '', 'a\0', 'a'.repeat(3000)]
function* spoiled(value: any): Generator<[place: string, request: any]> {
  // A number sent as text is wrong everywhere.
  for (const bad of typeof value === 'number' ? [...junk, String(value)] : junk) yield ['=' + JSON.stringify(bad).slice(0, 5), bad]
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) yield [' too long', Array(3000).fill(value[0])]
  else yield ['.unknown', { ...value, unknown: 1 }]
  for (const key of Object.keys(value)) {
    const { [key]: part, ...rest } = value
    if (!Array.isArray(value)) yield ['.' + key + ' missing', rest]
    for (const [place, bad] of spoiled(part)) {
      yield ['.' + key + place, Object.assign(Array.isArray(value) ? [] : {}, value, { [key]: bad })]
    }
  }
}
function accepted(check: Check, value: unknown) {
  try { return check(value) !== false } catch (error) {
    // A check that crashes would answer 500.
    if (error instanceof PlayerError || error instanceof SessionError) return false
    throw error
  }
}
function passing(check: Check, valid: unknown) {
  expect(accepted(check, valid)).toBe(true)
  return Array.from(spoiled(valid)).filter(([, request]) => accepted(check, request)).map(([place]) => place)
}

const start = '2026-04-15T08:00:00.000Z', end = '2026-04-15T10:00:00.000Z'
const ref = (n: number) => n.toString(16).padStart(64, '0')
const record = { key: ref(1), sessionId: 'game', hero: 'Player', label: 'Friday', unit: '$', start, end, minutes: 120,
  buyIn: 100, buyOut: 150, stack: 10, net: 60, opponents: [{ name: 'Alex', net: -60 }] }

it('stores no ledger with a wrong value or amounts that contradict each other', () => {
  expect(passing(validRecord, record)).toEqual(['.sessionId=null', '.minutes=null', '.minutes=1.5', '.opponents=[]', '.opponents.0.net=-1'])
  expect(passing(validSave, { record, version: start }).filter(place => !place.startsWith('.record.'))).toEqual(['.version=null'])
  expect(passing(validDelete, { key: record.key, version: start })).toEqual([])
  // Amounts that add up but are negative, too large or no whole cents, and times that cannot be.
  for (const change of [{ net: 61 }, { buyIn: -100, net: 260 }, { buyOut: -150, net: -240 }, { stack: -10, net: 40 }, { buyIn: 99.5, net: 60.5 },
    { buyOut: 1e13, net: 1e13 - 90 }, { start: end, end: start, minutes: null }, { end: null }, { start: null }, { minutes: 122 }]) {
    expect(validRecord({ ...record, ...change }), JSON.stringify(change)).toBe(false)
  }
  // A seat that is still open has no end, and an old ledger has no times at all.
  expect(validRecord({ ...record, end: null, minutes: null })).toBe(true)
  expect(validRecord({ ...record, start: null, end: null, minutes: null })).toBe(true)
})

it('takes only exact times that Postgres can store', () => {
  expect([start, '0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z'].map(instant)).toEqual([true, true, true])
  expect(['0000-12-31T23:59:59.999Z', '2026-02-30T00:00:00.000Z', '2026-04-15', null].map(instant)).toEqual(Array(4).fill(false))
})

it('keeps a finished ledger until a later or an equal result arrives', () => {
  const live = { ...record, buyOut: 0, stack: 160, end: null }, later = '2026-04-15T11:00:00.000Z'
  const done = { ...record, buyOut: 160, stack: 0 }
  expect([live, { ...live, end: later }, { ...done, end: null }, { ...done, end: start }].map(next => olderLedger(done, next))).toEqual(Array(4).fill(true))
  expect([done, { ...done, end: later }].map(next => olderLedger(done, next))).toEqual([false, false])
  expect([done, live].map(next => olderLedger(live, next))).toEqual([false, false])
  // Old ledgers have no times. The same file can be imported again.
  const untimed = { ...done, start: null, end: null, minutes: null }
  expect(olderLedger(untimed, untimed)).toBe(false)
})

const counts = { count: 3, graded: 2, correct: 1 }
const group = (label: string, changes = {}) => ({ label, ...counts, ms: 12345, review: 1, solved: 2, evLoss: 3.5, ...changes })
const config = { difficulty: 'basic', seats: 2, stack: 100, position: 'any', street: 'any', decision: 'any', profile: 'balanced',
  rates: { fold: 45, raise: 10, bet: 50 } }
const item = { key: 'odds:1', title: 'Pot odds', mode: 'odds', stage: 1, due: '2026-12-16T06:00:00.000Z', reason: 'incorrect',
  ref: { seed: 'abc', index: 2, config } }
const finish = (mode: string, label: string, items: object[], changes = {}) => ({ op: 'finish', id: 'run', changes: items.map((entry, i) => ({ key: 'k' + i, item: { ...entry, key: 'k' + i } })),
  summary: { id: 'run', mode, at: '2026-12-15T20:01:00.000Z', ...counts, ms: 12345, evLoss: 3.5, solved: 2, byStreet: [group('Flop')], byPosition: [{ label: 'BTN', ...counts }],
    weakest: 'Flop', byMode: [group(label)], byDecision: [group('odds')], reviews: { recurring: 1, resolved: 1 }, ...changes } })
const saved = { ...item, mode: 'personal', ref: { handId: 'h1', hero: 0, frame: 3 } }

it('stores no training report or mistake with a wrong value', () => {
  expect(passing(validOperation, { op: 'start', id: 'run', mode: 'odds', count: 5, custom: false })).toEqual(['.custom=true'])
  expect(passing(validOperation, { op: 'remove', key: 'odds:1' })).toEqual([])
  expect(passing(validOperation, finish('odds', 'odds', [item]))).toEqual(['.changes=[]', '.changes.0.item=null', '.changes.0.item.title=""',
    '.changes.0.item.ref.config.position=""', '.changes.0.item.ref.config.decision=""', '.changes.0.item.ref.config.profile=""',
    '.summary.byStreet=[]', '.summary.byStreet.0.label=""', '.summary.byStreet.0.evLoss=1.5', '.summary.byPosition=[]', '.summary.byPosition.0.label=""', '.summary.weakest=""'])
  expect(passing(validOperation, finish('personal', 'personal', [saved])).filter(place => place.startsWith('.changes.0.item.ref'))).toEqual([])
  for (const at of ['2026-13-45T20:01:00.000Z', '15 December 2026']) expect(validOperation(finish('odds', 'odds', [], { at }))).toBe(false)
})

it('counts the saved mistakes of a training set and reads only its own page cursors', () => {
  const both = [group('odds', { count: 2, graded: 1, ms: 12000, solved: 1 }), group('equity', { count: 1, graded: 1, correct: 0, ms: 345, solved: 1, review: 0, evLoss: 0 })]
  const daily = (modes: string[], byMode = both) => validOperation(finish('daily', 'odds', modes.map(mode => ({ ...item, mode })), { byMode }))
  expect([daily(['odds', 'equity', 'odds']), daily(['odds', 'odds', 'odds']), daily(['equity', 'equity'])]).toEqual([true, false, false])
  expect([daily([], both.map(part => ({ ...part, label: 'odds' }))), validOperation(finish('odds', 'equity', []))]).toEqual([false, false])
  const solved = ['a', 'b', 'c', 'd'].map(key => ({ key, item: null }))
  expect(validOperation({ ...finish('odds', 'odds', []), changes: solved })).toBe(false)
  // Free covers a hand from the user's own library, but no other opponent and no daily set with one paid kind in it.
  expect(freeExercise(saved as never)).toBe(true)
  const against = (rates: object) => freeExercise({ ...item, ref: { ...item.ref, config: { ...config, rates } } } as never)
  expect([{ fold: 45, raise: 10, bet: 50 }, { fold: 45, raise: 20, bet: 50 }, { fold: 45, raise: 10, bet: 60 }].map(against)).toEqual([true, false, false])
  expect(freeDaily({ byMode: [{ label: 'odds', count: 2 }, { label: 'ranges', count: 1 }] } as never)).toBe(false)
  const cursors = [{}, ['a'], ['a', 'b', 'c'], [null, null], [1, null], [null, {}]].map(v => Buffer.from(JSON.stringify(v)).toString('base64url'))
  expect(['', '%', 'abc', ...cursors].map(readCursor)).toEqual(Array(9).fill(null))
  // One of the two lists can go on alone.
  expect([nextCursor('a', null), nextCursor(null, 'b'), nextCursor(null, null)].map(cursor => cursor === null)).toEqual([false, false, true])
})

it('checks each mistake of an older tab, which sends no breakdown', () => {
  const old = (mode: string, kind: string) => {
    const { summary: { byMode: _byMode, byDecision: _byDecision, reviews: _reviews, ...summary }, ...request } = finish(mode, 'odds', [{ ...item, mode: kind }])
    return validOperation({ ...request, summary })
  }
  expect([old('odds', 'odds'), old('mistakes', 'equity')]).toEqual([true, true])
  expect([old('odds', 'equity'), old('mistakes', 'other'), old('other', 'other'), old('daily', 'odds')]).toEqual(Array(4).fill(false))
})

it('takes no table hand and no player with a wrong value', () => {
  const hand = { handKey: ref(4), sessionId: 'game', format: 'heads-up', playedAt: start, unit: '$',
    seats: [{ ref: ref(1), stats: [0, 255] }, { ref: ref(2), stats: [1] }] }
  expect(passing(observationInputs, { hands: [hand] })).toEqual(['.hands.0.playedAt=null', '.hands.0.unit missing', '.hands.0.unit=null',
    '.hands.0.seats.0.stats=[]', '.hands.0.seats.1.stats=[]'])
  const identify = (command: any) => editDirectory([], command, true)
  const players = [{ ref: ref(1), aliases: ['Ace'], name: 'Me', isSelf: true }, { ref: ref(2), aliases: ['Bo'], group: ref(8) }]
  expect(passing(identify, { op: 'identify', players, sameHand: [[ref(1), ref(2)]] })).toEqual([
    '.players.0.aliases=[]', '.players.0.name missing', '.players.0.name=null', '.players.0.isSelf missing', '.players.0.isSelf=null', '.players.0.isSelf=true',
    '.players.1.group missing', '.players.1.group=null', '.sameHand missing', '.sameHand=null', '.sameHand=[]', '.sameHand too long', '.sameHand.0=[]'])
  // Without a shared hand nothing else looks at an ID.
  const [me] = players
  expect(passing(identify, { op: 'identify', players: [me] })).toEqual([
    '.players.0.aliases=[]', '.players.0.name missing', '.players.0.name=null', '.players.0.isSelf missing', '.players.0.isSelf=null', '.players.0.isSelf=true'])
  expect(accepted(identify, { op: 'identify', players: [me, me] })).toBe(false)
  const crowd = Array.from({ length: 513 }, (_, i) => ({ ref: ref(i), aliases: ['P'] }))
  expect(accepted(identify, { op: 'identify', players: crowd })).toBe(false)
  expect(accepted(identify, { op: 'identify', players: crowd.slice(1) })).toBe(true)
})

it('stores no session with a nested value, an unknown field or unsafe text', () => {
  const stats = { hero: 1, players: 6, pos: 'CO', format: 'short-handed', bb: 100, cents: true, currency: '$', net: -100, pot: 500, v: 3,
    agg: 0, calls: 1, vpip: true, pfr: false, tb: false, tbOpp: true, flop: false, sd: false, wsd: false }
  const insight = [1, 'JTs', 0, [1, 1, 1, 1], [0, 0, 0, 0], [['river-calls', 1, 8, 'call vs 90% pot']],
    [[3, 8, 50, 1.5, 'Call', 'Fold', 'Estimated gap', 1, 2, [['Call', -1.5, 1], ['Fold', 0, 0]]]], 0, 0, 1]
  const hand = { handId: 'h1', name: 'Hand #1', stats, insight, playedAt: start, observationKey: ref(9) }
  // The second of three parts, with one hand in each.
  const save = { op: 'save', session: { id: 'game', label: 'Friday', importedAt: start, playedAt: start }, uploadId: 'part', expected: 3, offset: 1,
    final: false, items: [hand] }
  const places = passing(sessionRequest, save)
  expect(places.filter(place => !place.startsWith('.items'))).toEqual(['.unknown', '.session.unknown', '.session.playedAt missing', '.session.playedAt=null',
    '.offset missing'])
  expect(places.filter(place => /^\.items.*(=\{\}|="a.*|too long|unknown)$/.test(place))).toEqual([])
  // A hand may have no name, date, table or cards, and a decision no score.
  expect(places).toEqual(expect.arrayContaining(['name', 'playedAt', 'observationKey', 'insight', 'insight.1', 'insight.6.0.2', 'insight.6.0.3', 'insight.6.0.9']
    .map(field => '.items.0.' + field + '=null')))
  for (const hero of [-1, 1.5, 10]) expect(accepted(sessionRequest, { ...save, items: [{ ...hand, stats: { ...stats, hero } }] })).toBe(false)
  // The pages read these lists by position.
  const [fact, grade] = [insight[5], insight[6]].map(list => (list as unknown[][])[0])
  const changed = (at: number, row: unknown[]) => accepted(sessionRequest, { ...save, items: [{ ...hand, insight: Object.assign([...insight], { [at]: [row] }) }] })
  const graded = (at: number, value: unknown) => changed(6, Object.assign([...grade], { [at]: value }))
  expect([changed(5, [7, ...fact.slice(1)]), graded(2, 100), graded(3, 0)]).toEqual([true, true, true])
  expect([changed(5, [8, ...fact.slice(1)]), changed(5, [...fact, 1]), changed(6, [...grade, 1]), graded(0, 4), graded(2, 101), graded(3, -1), graded(9, [['Call', 1, 0, 0]])]).toEqual(Array(7).fill(false))
  for (const empty of [{ items: [] }, { items: [], expected: 0, offset: 0, final: true, uploadId: undefined }]) expect(accepted(sessionRequest, { ...save, ...empty })).toBe(false)
  expect(passing(sessionRequest, { op: 'check', handIds: ['h1', 'h2'] })).toEqual(['.unknown', '.handIds=[]'])
  expect(passing(sessionRequest, { op: 'rename', id: 'game', label: 'Friday' })).toEqual(['.unknown'])
  expect(accepted(sessionRequest, { op: 'rename', id: 'game', label: 'Friday\nnight' })).toBe(false)
  expect(passing(sessionRequest, { op: 'archive', id: 'game', keepFavorites: false })).toEqual(['.unknown', '.keepFavorites missing', '.keepFavorites=true'])
  expect(passing(sessionRequest, { op: 'delete', id: 'game', confirm: 'DELETE' })).toEqual(['.unknown'])
})
