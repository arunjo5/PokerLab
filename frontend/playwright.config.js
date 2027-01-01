import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

const url = 'http://127.0.0.1:5197';
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.js',
  snapshotPathTemplate: '{testDir}/snapshots/{arg}{ext}',
  use: {
    baseURL: url,
    locale: 'en-US',
    timezoneId: 'UTC',
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  expect: {
    timeout: 10000,
    // Allow rasterization differences between CI and local system fonts.
    toHaveScreenshot: { animations: 'disabled', maxDiffPixelRatio: .035 },
  },
  webServer: {
    command: 'npm run dev:pro -- --port 5197 --strictPort',
    url,
    // The Local Pro server reads and writes a fictional account under HOME.
    env: { HOME: resolve('test-results/profile') },
    reuseExistingServer: false,
  },
});
