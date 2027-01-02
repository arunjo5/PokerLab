// Run with npm run test:postgres. The configured database must be a local
// test database. This case uses only connection-local temporary relations.
// Repeat the synthetic demo's heads-up hands with unique IDs, retaining the
// normal cards, actions, personal stats, grades and opponent lookup keys.
import { afterAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { compactImport } from '@/lib/handStorage'
import { sessionRequest } from '@/lib/sessionData'
import { pack } from '@/lib/sessionStore'
import { sampleSessions } from '../../frontend/src/playgroundData.js'
import { screenSession } from '../../frontend/src/reviewSession.js'
import { analyzeHand } from '../../frontend/src/sessionStats.js'
import { buildReportItems } from '../../frontend/src/reportData.js'

// The size of a report does not depend on how exact its river grades are.
vi.mock('../../frontend/src/solverEngine.js', async original => {
  const engine = await original()
  return { ...engine, solve: (board, oop, ip, spot, opts) => engine.solve(board, oop, ip, spot, { ...opts, iterations: 256 }) }
})

const session = { id: 's' + 'a'.repeat(64), label: 'Friday night',
  playedAt: '2026-01-01T00:00:00.000Z', importedAt: '2026-01-02T00:00:00.000Z' }
const owner = 'c' + 'a'.repeat(24)
const ref = n => n.toString(16).padStart(64, '0')

function fixtures() {
  const { hands } = screenSession(sampleSessions.flatMap(s => s.hands).map(({ replay, number, id }, i) => ({
    id, handId: id, name: 'Hand #' + number,
    replay: { ...replay, session: { ...session, at: session.playedAt }, playedAt: session.playedAt,
      refs: [ref(1), ref(2)], observationKey: ref(i + 3), stats: analyzeHand(replay) },
  })))
  const items = buildReportItems(hands)
  sessionRequest({ op: 'save', session, items, offset: 0, expected: items.length, final: true })
  return hands.map(({ replay }, n) => {
    const players = replay.setup.seats.map(s => s.cards?.length === 2 ? { kind: 'hand', hand: s.cards } : null)
    const row = compactImport({ isReplay: true, replay, players, board: replay.board })
    return { n, ...row, data: pack(items[n]).toString('base64') }
  })
}

afterAll(() => prisma.$disconnect())

it('compares compact reports with the same playable hands, including indexes and TOAST', async () => {
  const sample = fixtures()
  expect(sample.length).toBeGreaterThan(100)
  await prisma.$transaction(async tx => {
    const [db] = await tx.$queryRaw`SELECT current_database() AS name`
    expect(db.name).toBe('pokerlab_phase5_test')
    await tx.$executeRaw`CREATE TEMP TABLE bench_reports (LIKE "ImportSession" INCLUDING ALL) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE bench_hands (LIKE "SessionHand" INCLUDING ALL) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE bench_replays (LIKE "Search" INCLUDING ALL) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO pg_temp.bench_reports
      ("userId",id,label,"playedAt","importedAt",expected,complete,upload,received)
      VALUES (${owner},${session.id},${session.label},now(),now(),10000,true,now(),10000)`
    let start = 1
    for (const hands of [237, 10000]) {
      // Both sides use the same 36-character deal key and date distribution.
      await tx.$executeRaw`
        INSERT INTO pg_temp.bench_hands ("userId","handId","sessionId","playedAt",data)
        SELECT ${owner}, lpad(i::text, 36, '0'), ${session.id}, now() + i * interval '30 seconds', decode(f.data, 'base64')
        FROM generate_series(${start}::int,${hands}::int) g(i)
        JOIN jsonb_to_recordset(${JSON.stringify(sample)}::jsonb) AS f(n int, data text)
          ON f.n = (i - 1) % ${sample.length}::int`
      await tx.$executeRaw`
        INSERT INTO pg_temp.bench_replays (id,"userId","handId",name,"playedAt","isReplay",players,board,odds,replay)
        SELECT lpad(i::text, 25, '0'), ${owner}, lpad(i::text, 36, '0'), 'Hand #' || i, now() + i * interval '30 seconds',
          true, f.players, f.board, '{}'::jsonb, f.replay
        FROM generate_series(${start}::int,${hands}::int) g(i)
        JOIN jsonb_to_recordset(${JSON.stringify(sample)}::jsonb) AS f(n int, replay jsonb, players jsonb, board jsonb)
          ON f.n = (i - 1) % ${sample.length}::int`
      const [result] = await tx.$queryRaw`
        SELECT (SELECT count(*)::int FROM pg_temp.bench_hands) AS reports,
          (SELECT count(*)::int FROM pg_temp.bench_replays) AS replays,
          (pg_total_relation_size('pg_temp.bench_reports') + pg_total_relation_size('pg_temp.bench_hands'))::int AS "reportBytes",
          pg_total_relation_size('pg_temp.bench_replays')::int AS "replayBytes"`
      expect(result.reports).toBe(hands)
      expect(result.replays).toBe(hands)
      expect(result.reportBytes).toBeLessThan(result.replayBytes)
      console.log('Synthetic heads-up storage (bytes including indexes)', { ...result, bothBytes: result.reportBytes + result.replayBytes })
      start = hands + 1
    }
  }, { timeout: 30000 })
}, 45000)
