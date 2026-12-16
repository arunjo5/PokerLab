import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localAccount } from './localAccount.js';

// Separate from the normal Vite config on purpose. There is no /api proxy here.
export default defineConfig({
  server: { host: '127.0.0.1', port: 5174, strictPort: true, cors: false },
  plugins: [react(), {
    name: 'local-pro-account',
    apply: 'serve',
    configureServer(server) {
      if (server.config.server.host !== '127.0.0.1') {
        throw new Error('Local Pro must run on 127.0.0.1.');
      }
      server.middlewares.use('/api', localAccount(join(homedir(), '.pokerlab', 'local-pro-v1.json')));
    },
  }],
});
