import { defineConfig } from '@playwright/test';
import process from 'node:process';
import { randomUUID } from 'node:crypto';

const database = process.env.POKERLAB_TEST_DATABASE_URL;
const url = database && new URL(database);
if (!url || !['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/pokerlab_phase5_test' ||
    url.searchParams.getAll('host').some(host => !host.startsWith('/tmp/'))) {
  throw new Error('Use a disposable local pokerlab_phase5_test database.');
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.postgres.js',
  use: {
    baseURL: 'http://127.0.0.1:5199', timezoneId: 'UTC',
    trace: 'retain-on-failure', screenshot: 'only-on-failure',
  },
  timeout: 90000,
  expect: { timeout: 10000 },
  webServer: [{
    command: 'npm run start -- --hostname 127.0.0.1 --port 3199',
    cwd: '../backend',
    url: 'http://127.0.0.1:3199/api/health',
    env: { DATABASE_URL: database, AUTH_SECRET: randomUUID(), AUTH_URL: 'http://127.0.0.1:5199',
      UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', STRIPE_SECRET_KEY: '' },
  }, {
    command: 'node e2e/local-proxy.js',
    url: 'http://127.0.0.1:5199',
  }],
});
