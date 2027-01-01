// Cash signs besides '$'. Replays without a sign are in dollars.
export const CURRENCIES = ['€', '£', '¥', '₹'];

// Count players dealt in at the start of the hand. A six-handed pot that
// gets heads up on the flop still belongs to the short-handed sample.
export const dealtIn = seat => !!seat && !seat.sittingOut && !seat.sitOut &&
  seat.dealtIn !== false && (seat.stack == null || seat.stack > 0);

// Cut a name without leaving half an emoji, which the API refuses.
export const cutName = (name, length) => name.slice(0, length).replace(/[\ud800-\udbff]$/, '');

export function dealtCount(replay) {
  const seats = replay?.setup?.seats;
  return Array.isArray(seats) ? seats.filter(dealtIn).length : 0;
}

export function formatForCount(count) {
  if (!(count >= 2)) return null;
  return count === 2 ? 'heads-up' : count <= 6 ? 'short-handed' : 'full-ring';
}

export function handFormat(replay) {
  return formatForCount(dealtCount(replay));
}

export function formatLabel(format) {
  return { 'heads-up': 'Heads-up', 'short-handed': 'Short-handed', 'full-ring': 'Full ring' }[format] || 'Unknown';
}

// Old replays sometimes only carried the owner's hole cards. An explicit
// null, absence or spectator seat is authoritative even at showdown.
export function historyHero(replay) {
  const seats = replay.setup?.seats || [];
  if (replay.heroAbsent) return -1;
  if (Number.isInteger(replay.hero)) return dealtIn(seats[replay.hero]) ? replay.hero : -1;
  if ('hero' in replay || replay.roster || replay.refs) return -1;
  const revealed = seats.flatMap((s,i) => dealtIn(s) && s.cards?.length === 2 ? [i] : []);
  return revealed.length === 1 ? revealed[0] : -1;
}
