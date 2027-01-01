import { describe, expect, it } from 'vitest';
import { sittings } from './historyDates.js';

const at = (...times) => times.map(playedAt => ({ playedAt }));
const sizes = rows => sittings(rows).map(group => group.length);

describe('sittings', () => {
  it('ends a sitting after a break of more than six hours, not at midnight', () => {
    expect(sizes(at('2026-11-01T22:00:00Z', '2026-11-02T02:00:00Z', '2026-11-02T08:00:00Z', '2026-11-02T14:00:01Z'))).toEqual([3, 1]);
  });

  it('keeps hands without a date and files in another order together', () => {
    expect(sizes(at(null, '2026-11-01T22:00:00Z', null, '2026-11-03T22:00:00Z', null))).toEqual([3, 2]);
    expect(sizes(at(null, null))).toEqual([2]);
    expect(sizes(at('2026-11-03T22:00:00Z', '2026-11-01T22:00:00Z'))).toEqual([2]);
  });
});
