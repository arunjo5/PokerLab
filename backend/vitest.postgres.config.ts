import { defineConfig } from 'vitest/config'
import base from './vitest.config'

const source = process.env.POKERLAB_TEST_DATABASE_URL
const url = source ? new URL(source) : null
if (!url || !['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/pokerlab_phase5_test' ||
  url.searchParams.getAll('host').some(host => !host.startsWith('/tmp/'))) {
  throw new Error('Set POKERLAB_TEST_DATABASE_URL to a local database named pokerlab_phase5_test.')
}

export default defineConfig({
  ...base,
  test: { environment: 'node', env: { DATABASE_URL: source! }, include: ['integration/*.postgres.mjs'] },
})
