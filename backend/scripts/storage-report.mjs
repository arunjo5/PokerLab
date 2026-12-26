// Run with a read-only Postgres role where possible. No user IDs, names,
// connection strings, replay contents or account-specific rows are printed.
import { PrismaClient } from '@prisma/client'

const db = new PrismaClient({ log: [] })
try {
  const report = await db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const [usage] = await tx.$queryRaw`
      SELECT pg_database_size(current_database()) AS bytes,
        (SELECT count(*) FROM "User") AS users`
    const tables = await tx.$queryRaw`
      SELECT relname AS name, n_live_tup AS "estimatedRows",
        pg_table_size(relid) AS "tableBytes", pg_indexes_size(relid) AS "indexBytes",
        pg_total_relation_size(relid) AS "totalBytes"
      FROM pg_stat_user_tables WHERE schemaname = current_schema()
      ORDER BY "totalBytes" DESC, name`
    return { usage, tables }
  })
  const users = Number(report.usage.users)
  const bytes = Number(report.usage.bytes)
  const tableBytes = report.tables.reduce((sum, row) => sum + Number(row.totalBytes), 0)
  console.log(JSON.stringify({
    databaseBytes: bytes, tablesAndIndexesBytes: tableBytes, users,
    meanTableBytesPerAccount: users ? Math.round(tableBytes / users) : null,
    tables: report.tables,
  }, (_, value) => typeof value === 'bigint' ? Number(value) : value, 2))
} catch {
  console.error('Storage report unavailable. Check database connectivity and read permissions.')
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
