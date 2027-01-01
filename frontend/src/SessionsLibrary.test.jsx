import { render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionsLibrary } from './SessionsLibrary.jsx';
import { IMPORT_VERSION } from './saveSession.js';

afterEach(() => vi.unstubAllGlobals());

it('marks reports of an older importer in the session list', async () => {
  const row = (id, more) => ({ id, label: id, hands: 3, replays: 3, complete: true, legacy: false, ...more });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ sessions: [
    row('Before', { importVersion: 0 }), row('After', { importVersion: IMPORT_VERSION }), row('Replays', { legacy: true }),
  ] }) })));
  render(<SessionsLibrary/>);
  const entry = async name => within((await screen.findByRole('heading', { name })).closest('article'));
  expect((await entry('Before')).getByText(/Some hands may be missing/)).toBeInTheDocument();
  expect((await entry('After')).queryByText(/Older import/)).toBeNull();
  expect((await entry('Replays')).getByText(/save the full report before archiving/)).toBeInTheDocument();
});
