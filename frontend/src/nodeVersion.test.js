import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const node = (rel) => JSON.parse(read(rel)).engines?.node;

// engines overrides the Vercel dashboard, so a change here changes production
it('pins the Node version of each Vercel project, and CI follows it', () => {
  expect(node('../package.json')).toBe('22.x');
  expect(node('../../backend/package.json')).toBe('24.x');
  const ci = read('../../.github/workflows/ci.yml');
  expect(ci).not.toMatch(/node-version:/);
  expect(ci.match(/node-version-file: (frontend|backend)\/package\.json/g)).toHaveLength(2);
});
