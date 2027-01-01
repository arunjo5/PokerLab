import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

// Not UTC, as on CI, so that a mix-up of local time and UTC fails a test.
process.env.TZ = 'America/New_York'

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    // next-auth imports next/server without an extension, which only Vite resolves
    server: { deps: { inline: ['next-auth'] } },
  },
})
