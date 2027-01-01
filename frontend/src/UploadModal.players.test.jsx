import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderModal } from './uploadTestHarness.jsx';

const roster = vi.hoisted(() => ({ names: [], reads: 0 }));
vi.mock('./pokernowImport.js', async original => ({ ...await original(), parsePokerNowLog: () => ({
  rawHands: [], players: roster.names.map((name, i) => ({ id: 'id-0000' + i, count: 1, get name() { roster.reads++; return name; } })),
}) }));
beforeEach(() => { roster.reads = 0; });

async function rows(names) {
  roster.names = names;
  const { container } = renderModal();
  const file = new File(['{}'], 'log.json', { type: 'application/json' });
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
  await screen.findByText(/players in this log/);
  return [...container.querySelectorAll('.upload-player-name')].slice(1).map(row => row.textContent);
}

it('adds the end of the ID only to a name that several players share', async () => {
  expect(await rows(['Sam', 'Alex', 'Sam'])).toEqual(['Sam · …00000', 'Alex', 'Sam · …00002']);
});

it('does not compare every player with every other player', async () => {
  expect(await rows(Array.from({ length: 300 }, (_, i) => 'Player ' + i))).toHaveLength(300);
  expect(roster.reads).toBeLessThan(300 * 30);
});
