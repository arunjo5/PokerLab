import { preview } from 'vite';

await preview({
  configFile: false, envFile: false,
  preview: { host: '127.0.0.1', port: 5199, strictPort: true, cors: false,
    proxy: { '/api': { target: 'http://127.0.0.1:3199' } } },
});
