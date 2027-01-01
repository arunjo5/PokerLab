// Local Pro (frontend/dev) must accept, refuse and answer like the real API.
// Every request below goes to both, each with its own empty Pro account.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { localAccount } from '../../frontend/dev/localAccount.js'
import { exampleReplay } from '../../frontend/src/playgroundExample.js'
import { analyzeHand } from '../../frontend/src/sessionStats.js'

const identity = vi.hoisted(() => ({ id: '' }))
vi.mock('@/auth', () => ({ auth: () => ({ user: identity }) }))
vi.mock('@/lib/rateLimit', () => ({ limit: () => ({ ok: true }), getClientIp: () => '127.0.0.1' }))

const routes = Object.entries(import.meta.glob('../src/app/api/**/route.ts')).map(([file, load]) => {
  const path = file.slice('../src/app/api'.length, -'/route.ts'.length)
  return { load, param: path.match(/\[(\w+)\]$/)?.[1], match: new RegExp('^' + path.replace(/\[\w+\]$/, '([^/]+)') + '$') }
}).sort((a, b) => !!a.param - !!b.param)

async function realApi(method, url, body) {
  const { pathname } = new URL(url, 'http://localhost')
  const route = routes.find(r => r.match.test(pathname))
  const handler = route && (await route.load())[method]
  if (!handler) return { status: route ? 405 : 404 }
  const request = new NextRequest('http://localhost/api' + url, { method, ...(body && { body: JSON.stringify(body) }) })
  const response = await handler(request, { params: { [route.param]: pathname.match(route.match)[1] } })
  return { status: response.status, data: await response.json() }
}

const host = '127.0.0.1:5174'
let directory, server
async function localPro(method, url, body) {
  const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method, url, socket: { remoteAddress: '127.0.0.1', localPort: 5174 }, headers: { host, origin: 'http://' + host },
  })
  const answer = {}
  await server(request, {
    writeHead(status) { answer.status = status },
    end(data) { answer.data = JSON.parse(data) },
  })
  return answer
}

beforeAll(async () => {
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`
  expect(db.name).toBe('pokerlab_phase5_test')
  directory = mkdtempSync(join(tmpdir(), 'local-pro-'))
})
afterAll(async () => {
  rmSync(directory, { force: true, recursive: true })
  await prisma.$disconnect()
})

// Only generated IDs, cursors and the time of saving may differ.
const generated = /^(c[a-z0-9]{24}|[0-9a-f]{32}|[0-9a-f-]{36})$/
const recent = value => /^20.*Z$/.test(value) && Date.now() - Date.parse(value) < 60000
const plain = data => JSON.parse(JSON.stringify(data ?? null, (key, value) =>
  key === 'userId' ? undefined : key === 'resetIn' ? 'now' : typeof value !== 'string' ? value :
    /^(code|nextCursor)$/.test(key) || generated.test(value) ? 'id' :
      key === 'updatedAt' || recent(value) ? 'now' : value))

async function compare(steps) {
  const logs = []
  identity.id = randomUUID()
  await prisma.user.create({ data: { id: identity.id, plan: 'pro' } })
  const file = join(directory, identity.id + '.json')
  writeFileSync(file, JSON.stringify({ hands: [], ranges: [], solves: [], links: [] }))
  server = localAccount(file)
  try {
    for (const send of [realApi, localPro]) {
      const log = []
      logs.push(log)
      await steps(async (method, url, body) => {
        await new Promise(done => setTimeout(done, 2)) // save times decide the order
        const { status, data } = await send(method, url, body)
        const request = [method, url, body && JSON.stringify(body).slice(0, 100)].join(' ')
        log.push({ request, status, answer: status < 400 ? plain(data) : data?.code })
        return data ?? {}
      })
    }
  } finally {
    await prisma.user.deleteMany({ where: { id: identity.id } })
  }
  const [real, local] = logs
  expect(local).toHaveLength(real.length)
  real.forEach(({ request, ...expected }, i) => {
    const { request: _request, ...answer } = local[i]
    expect.soft(answer, `${request}: API ${expected.status}, Local Pro ${answer.status}`).toEqual(expected)
  })
}

// The app gives a hand its ID. The word at the start tells it from a generated one.
const spotId = 'spot' + randomUUID().replaceAll('-', '')
const long = length => 'x'.repeat(length)
const card = text => ({ v: text[0], s: text[1] })
const pocket = (...cards) => ({ kind: 'hand', hand: cards.map(card) })
const at = '2026-04-15T08:00:00.000Z'
const session = { id: 'game', label: 'Friday', playedAt: at, importedAt: at }
const replay = { ...exampleReplay, playedAt: at, session: { ...session, at } }
const stats = analyzeHand(replay)
const spot = { players: [pocket('Ah', 'Ad'), { kind: 'range', range: ['KK', 'QQ'] }], board: [], odds: {} }
const imported = (handId, fields) => ({ handId, name: 'Hand', players: [null, null], board: [], odds: {},
  isReplay: true, replay: { ...replay, stats }, ...fields })
const sizes = (...percent) => percent.map(pct => ({ id: 'b' + pct, pct, on: true }))
const side = { kind: 'range', keys: ['AA', 'KK'] }
const solve = (betSizes = sizes(33, 75)) => ({ name: 'River', summary: { exploit: 0.4 }, config: {
  board: ['Qh', '8d', '5c', '3s', '2h'].map(card), oopSide: side, ipSide: side, spot: { pot: 20, stack: 80, allIn: true, betSizes },
} })

it('stores and lists hands, ranges, solves and links like the API', () => compare(async call => {
  const { search } = await call('POST', '/searches', { ...spot, name: 'A\u200bB', other: 1 })
  await call('POST', '/searches', { ...spot, scenario: 'text', playerNames: ['Me', null], favorite: true })
  // The same hand again updates its row. An autosave leaves a starred row alone and adds a new one.
  for (const fields of [{}, { board: [card('2c')], name: 'Spot', favorite: true }, {}, { favorite: true }, { id: 'x' }, { id: 5 }]) {
    await call('POST', '/searches', { id: spotId, ...spot, ...fields })
  }
  for (const fields of [{ favorite: true }, { name: 'New' }, { touch: true }]) await call('PATCH', '/searches/' + search.id, fields)
  await call('POST', '/searches/import', { items: [imported('h1'), imported('h2')] })
  await call('POST', '/searches/import', { items: [imported('h2')] })
  await call('POST', '/searches/import', { items: [imported('old', { replay: exampleReplay }), imported('odd', { replay: { ...replay, stats: { v: 3 } } })] })
  const { stored } = await call('POST', '/searches/import', { items: [imported('h2'), imported('h3')], preserveExisting: true })
  const hand = stored[1].id
  await call('GET', '/searches/' + hand)
  // A later importer corrects a saved replay, and a seat chosen later is added.
  const reading = { importVersion: 1, setup: { ...replay.setup, sb: replay.setup.sb + 1 } }
  for (const [handId, first, later] of [['v1', {}, reading], ['v2', { hero: null }, {}]]) {
    const resend = fields => call('POST', '/searches/import', { items: [imported(handId, { replay: { ...replay, stats, ...fields } })], preserveExisting: true })
    await resend(first)
    const again = await resend(later)
    await call('GET', '/searches/' + again.stored[0].id)
  }
  const { searches, nextCursor } = await call('GET', '/searches?limit=3')
  await call('DELETE', '/searches/' + searches[2].id)
  await call('GET', '/searches?limit=3&cursor=' + nextCursor)
  for (const query of ['', '?starred=1', '?limit=0', '?limit=none']) await call('GET', '/searches' + query)
  await call('POST', '/stats/backfill', { items: [{ id: hand, stats }] })
  await call('PATCH', '/stats/review', { id: hand, hero: 0, flagged: true })
  for (const query of ['/review', '/review?sessions=1', '/review?limit=1', '/hands', '/hands?limit=1']) await call('GET', '/stats' + query)

  // An answer can be lost, so the browser may send a save twice.
  const { range } = await call('POST', '/ranges', { name: ' Open ', keys: ['AA', 'KK', 'AA'] })
  await call('POST', '/ranges', { name: 'Open', keys: ['AA', 'KK'] })
  await call('POST', '/ranges', { name: 'Sec\0ond', keys: ['AA'] })
  await call('PATCH', '/ranges/' + range.id, { name: 'First', keys: ['QQ'] })
  const saved = await call('POST', '/solves', solve())
  await call('POST', '/solves', solve())
  await call('PATCH', '/solves/' + saved.solve.id, { name: ' New ' })
  const { link } = await call('POST', '/share', { kind: 'scenario', payload: 'abc', name: ' Mine ' })
  await call('POST', '/share', { kind: 'scenario', payload: 'abc' })
  await call('GET', '/share/' + link.code)
  await call('PATCH', '/share/' + link.code, { name: ' ' })

  for (const fields of [{ players: null }, { players: Array(10).fill(null) }, { board: null }, { board: Array(6).fill(null) },
    { odds: null }, { odds: [] }, { name: long(201) }, { name: 5 }, { playerNames: [long(101)] }, { scenario: 5 },
    { board: [null] }, { odds: { 0: { equity: '50' } } }, { odds: { 0: Array(60).fill(1e308) } }, { name: 'A\0' }, { name: 'A\ud83c' },
    { replay: { x: long(49153) } }, { x: long(100 * 1024) }]) await call('POST', '/searches', { ...spot, ...fields })
  for (const fields of [{ players: Array(11).fill(null) }, { board: null }, { odds: null }, { name: long(201) },
    { handId: long(101) }, { replay: { x: long(49153) } }, { replay: { ...replay, board3: [null] } }]) {
    for (const preserveExisting of [false, true]) await call('POST', '/searches/import', { items: [imported('h9', fields)], preserveExisting })
  }
  for (const fields of [{}, { name: 5 }, { name: long(201) }, { x: long(8192) }]) await call('PATCH', '/searches/' + hand, fields)
  for (const items of [undefined, [], [{ id: hand, stats: { v: 3 } }], Array(101).fill({ id: hand, stats })]) {
    await call('POST', '/stats/backfill', { items })
  }
  await call('PATCH', '/stats/review', { id: hand, hero: 0, flagged: true, x: long(1024) })
  for (const fields of [{ name: null }, { name: ' ' }, { name: long(61) }, { keys: null }, { keys: [] }, { keys: ['ZZ'] }, { x: long(8192) }]) {
    await call('POST', '/ranges', { name: 'x', keys: ['AA'], ...fields })
    await call('PATCH', '/ranges/' + range.id, fields)
  }
  await call('PATCH', '/ranges/' + range.id, {})
  for (const body of [solve(sizes(20, 33, 40, 50, 60, 75, 100, 125, 150)), solve(null), { ...solve(), name: '' }, { ...solve(), summary: null },
    { ...solve(), config: {} }, { ...solve(), x: long(16384) }]) await call('POST', '/solves', body)
  for (const body of [{}, { name: '' }, { name: 'x', x: long(4096) }]) await call('PATCH', '/solves/' + saved.solve.id, body)
  for (const body of [{ kind: 'other', payload: 'a' }, { kind: 'replay', payload: 'a b' }, { kind: 'replay', payload: '' },
    { kind: 'scenario', payload: long(16385) }, { kind: 'replay', payload: 'a', name: long(101) }]) await call('POST', '/share', body)
  for (const body of [{}, { name: 5 }, { name: long(101) }]) await call('PATCH', '/share/' + link.code, body)
  for (const path of ['/ranges/' + range.id, '/solves/' + saved.solve.id, '/unknown', '/share/abcdef']) await call('GET', path)

  // Nothing that was refused may be listed.
  for (const list of ['/searches', '/ranges', '/solves', '/share']) await call('GET', list)
  for (const path of ['/searches/' + hand, '/ranges/' + range.id, '/solves/' + saved.solve.id, '/share/' + link.code]) {
    for (let i = 0; i < 2; i++) await call('DELETE', path)
  }
  await call('DELETE', '/searches')
}))

it('keeps players, sessions, bankroll and training like the API', () => compare(async call => {
  const refs = ['a', 'b', 'c'].map(c => c.repeat(64))
  const players = refs.map((ref, i) => ({ ref, aliases: ['P' + i], isSelf: i === 0 }))
  const { profiles } = await call('POST', '/players', { op: 'identify', players })
  const table = { handKey: 'd'.repeat(64), sessionId: 'game', playedAt: null, unit: '$', format: 'short-handed',
    seats: refs.map(ref => ({ ref, stats: [1, 2] })) }
  const counted = (...stats) => ({ ...table, seats: refs.map(ref => ({ ref, stats })) })
  for (const hand of [table, { ...table, playedAt: at, sessionId: 'other' }, counted(2, 5), counted(1, 9),
    { ...counted(2, 5), unit: '€' }, { ...counted(2, 6), unit: null }]) {
    await call('POST', '/observations', { hands: [hand] })
  }
  await call('POST', '/observations', { hands: [{ ...table, seats: [table.seats[0], table.seats[0]] }] })
  await call('GET', '/observations?sessionId=other')
  await call('POST', '/players', { op: 'merge', profileId: profiles?.[1].id, sourceId: profiles?.[2].id })
  await call('POST', '/players', { op: 'rename', profileId: profiles?.[1].id, name: 'Kim' })
  // A player without statistics still sat with the others, and an older log doesn't fill them again.
  // Only the unit of the hand still changes, unless an older tab sends it.
  await call('POST', '/players', { op: 'resetStats', profileId: profiles?.[1].id })
  for (const hand of [counted(2, 5), { ...counted(1, 9), unit: '€' }, { ...counted(2, 5), unit: null }]) {
    await call('POST', '/observations', { hands: [hand] })
    await call('GET', '/observations')
  }
  // An outdated page names fewer IDs than the profile has by now.
  await call('POST', '/players', { op: 'resetStats', profileId: profiles?.[1].id, refs: [] })
  // An empty place at the table, and a bomb pot that an older release counted.
  const other = { ...table, handKey: '0'.repeat(64), seats: [table.seats[0], { ref: null, stats: [] }, table.seats[2]] }
  await call('POST', '/observations', { hands: [other] })
  await call('GET', '/observations')
  await call('POST', '/observations', { hands: [table], uncounted: [other.handKey] })
  await call('GET', '/observations')
  await call('POST', '/players', { op: 'merge', profileId: profiles?.[1].id, sourceId: profiles?.[2].id })

  // A replay without statistics comes back for the analysis with its saved names.
  const pair = ['1', '2'].map(c => c.repeat(64))
  const { profiles: people } = await call('POST', '/players', { op: 'identify', players: pair.map(ref => ({ ref, aliases: ['Reed'], isSelf: false })) })
  const [one, two] = pair.map(ref => people?.find(p => p.refs.some(r => r.ref === ref))?.id)
  await call('POST', '/players', { op: 'rename', profileId: one, name: 'Robin' })
  const dealt = (handId, refs) => call('POST', '/searches/import', { preserveExisting: true,
    items: [imported(handId, { replay: { ...exampleReplay, refs, session: { ...session, id: 'names' } } })] })
  await dealt('n1', [pair[0], null])
  for (const path of ['/stats/hands', '/stats/review', '/searches']) await call('GET', path)
  // The two never met, so they can be one player. A hand with both is refused from then on.
  await call('POST', '/players', { op: 'merge', profileId: one, sourceId: two })
  await dealt('n2', pair)
  const { handId: _handId, ...favorite } = imported('n2', { replay: { ...exampleReplay, refs: pair }, favorite: true })
  await call('POST', '/searches', favorite)

  const { opp: _opp, ...personal } = stats
  const items = ['h1', 'h2', 'h3'].map(handId => ({ handId, name: 'Hand', playedAt: at, stats: personal, insight: null }))
  const save = { op: 'save', session, items, expected: 3, offset: 0, final: true }
  await call('POST', '/sessions', { ...save, uploadId: 'part', items: items.slice(0, 1), final: false })
  await call('POST', '/sessions', { ...save, uploadId: 'part', items: items.slice(1), offset: 1 })
  await call('POST', '/sessions', { ...save, items: [{ ...items[0], stats: { ...personal, hero: 1 - stats.hero } }], expected: 1 })
  const otherSeat = imported('h1', { replay: { ...replay, hero: 1 - stats.hero } })
  for (const item of [otherSeat, imported('h1')]) await call('POST', '/searches/import', { items: [item], preserveExisting: true })
  await call('POST', '/sessions', { op: 'check', handIds: ['h1', 'h2'] })
  for (const query of ['', '?session=game', '?session=a b']) await call('GET', '/sessions' + query)
  // A game changes its currency together with its replays. A part without a common hand is found by the ID.
  const { stored: [cash] } = await call('POST', '/searches/import', { preserveExisting: true, items: [imported('c1', {
    replay: { ...replay, setup: { ...replay.setup, cents: true }, stats: { ...stats, cents: true } } })] })
  for (const currency of ['€', undefined, '£']) {
    await call('POST', '/sessions', { ...save, session: { ...session, id: 'cash' }, items: [{ ...items[0], handId: 'c1', stats: { ...personal, cents: true, currency } }], expected: 1 })
    await call('GET', '/searches/' + cash.id)
    for (const id of [undefined, 'cash', 'gone', 'a b']) await call('POST', '/sessions', { op: 'check', handIds: ['h1', 'x'], id })
  }
  // The currency of a ledger counts for the whole game, also for the hands that a file lacks.
  const coins = (handId, currency) => ({ ...items[0], handId, stats: { ...personal, cents: true, currency } })
  await call('POST', '/observations', { hands: [{ ...table, handKey: '5'.repeat(64), sessionId: 'cash' }] })
  for (const currency of ['€', '$', 'chips']) {
    await call('POST', '/sessions', { ...save, session: { ...session, id: 'cash', currency }, items: [coins('c2', currency === '€' ? '€' : undefined)], expected: 1 })
    for (const path of ['/searches/' + cash.id, '/sessions?session=cash', '/observations?sessionId=cash']) await call('GET', path)
  }
  await call('POST', '/sessions', { op: 'delete', id: 'cash', confirm: 'DELETE' })

  const record = { key: 'e'.repeat(64), sessionId: 'game', unit: '$', hero: 'Me', label: 'Friday', start: at,
    end: '2026-04-15T10:00:00.000Z', minutes: 120, buyIn: 100, buyOut: 160, net: 60, stack: 0, opponents: [] }
  for (const change of [{}, {}, { net: 1 }, { key: 'f'.repeat(64), sessionId: 'gone' }]) {
    await call('POST', '/bankroll', { version: null, record: { ...record, ...change } })
  }
  await call('POST', '/sessions', { op: 'rename', id: 'game', label: 'Saturday' })
  for (const path of ['/bankroll', '/sessions?list=1', '/searches']) await call('GET', path)
  await call('DELETE', '/bankroll', { key: record.key, version: at })

  const start = { op: 'start', id: 'run', mode: 'odds', count: 5, custom: true }
  const summary = { id: 'run', mode: 'odds', at: new Date().toISOString(), count: 5, graded: 5, correct: 4, ms: 100, solved: 0, evLoss: 0,
    byStreet: [], byPosition: [], weakest: '' }
  const finish = { op: 'finish', id: 'run', summary, changes: [] }
  for (const body of [finish, start, start, { ...start, count: 4 }, { ...finish, changes: null }, finish, finish]) await call('POST', '/training', body)
  await call('GET', '/training')
  // The hand of a mistake was deleted during the set.
  const item = { key: 'personal:gone:0:0', mode: 'personal', title: 'Preflop decision', reason: 'incorrect', due: at, stage: 0,
    ref: { handId: 'gone', hero: 0, frame: 0 } }
  await call('POST', '/training', { ...start, id: 'own', mode: 'personal' })
  await call('POST', '/training', { op: 'finish', id: 'own', summary: { ...summary, id: 'own', mode: 'personal' }, changes: [{ key: item.key, item }] })
  await call('GET', '/training')

  // The report has no result for this hand, so its replay stays.
  await call('POST', '/searches/import', { items: [imported('h4')], preserveExisting: true })
  await call('POST', '/sessions', { op: 'archive', id: 'game', keepFavorites: false })
  await call('GET', '/sessions?list=1')
  await call('POST', '/sessions', { op: 'delete', id: 'game' })
  // Answers can be lost, so the browser may ask twice.
  for (let i = 0; i < 2; i++) await call('POST', '/sessions', { op: 'delete', id: 'game', confirm: 'DELETE' })
  // The rest of an import must not bring a deleted session back.
  await call('POST', '/searches/import', { items: [imported('h1')], preserveExisting: true, reported: true })
  await call('POST', '/observations?reported=1', { hands: [table] })
  await call('DELETE', '/bankroll', { key: record.key, version: at })
  for (const path of ['/sessions?list=1', '/bankroll', '/players', '/observations']) await call('GET', path)
  await call('POST', '/players', { op: 'resetAll', confirmation: 'RESET' })
}))
