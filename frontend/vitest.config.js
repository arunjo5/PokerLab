import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Not UTC, as on CI, so that a mix-up of local time and UTC fails a test.
process.env.TZ = 'America/New_York';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.js'],
    // Longer than one wait in vitest.setup.js, so that a failed wait names what is missing.
    testTimeout: 30000,
  },
});
