// Each ledger is one player's result for one table. Amounts stay in the
// ledger's integer unit (hundredths of currency, or whole chips) until display.
const cash = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const chips = new Intl.NumberFormat('en-US');

export function formatAmount(value, unit, signed = true) {
  if (!Number.isFinite(value)) return '—';
  const amount = Math.round(Math.abs(value));
  const sign = amount === 0 ? '' : value < 0 ? '−' : signed ? '+' : '';
  return sign + (unit === 'chips' ? chips.format(amount) : unit + cash.format(amount / 100));
}

export const unitName = unit => unit === 'chips' ? 'Chips' : 'Cash (' + unit + ')';

export function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  if (minutes < 1) return '<1m';
  const h = Math.floor(Math.round(minutes) / 60), m = Math.round(minutes) % 60;
  return [h && h + 'h', m && m + 'm'].filter(Boolean).join(' ');
}

// Ledger timestamps are UTC. Never invent a play date from the upload date.
const day = 86400000;
const iso = time => new Date(time).toISOString().slice(0, 10);
const playedAt = row => row.start || row.end ? Date.parse(row.start || row.end) : -Infinity;
export function playDay(row) {
  const time = playedAt(row);
  return Number.isFinite(time) ? iso(time) : '';
}
// One table stays one result, even when it is used again days later.
export function lastDay(row) {
  const end = Date.parse(row.end);
  return end - Date.parse(row.start) > day ? iso(end) : '';
}
export const snapshot = row => row.stack > 0;
export const timed = row => !snapshot(row) && Number.isFinite(row.minutes) && row.minutes > 0 &&
  Date.parse(row.end) > Date.parse(row.start);

export function orderedLedgers(records, unit) {
  return records.filter(row => row.unit === unit).sort((a, b) =>
    playedAt(a) - playedAt(b) || Date.parse(a.end) - Date.parse(b.end) || a.key.localeCompare(b.key));
}

export function previousMonth(month) {
  return iso(Date.parse(month + '-01') - day).slice(0, 7);
}

// Date inputs include the last UTC day. Compare it with the same number
// of complete calendar days immediately before the selection.
export function precedingDates(from, through) {
  const start = Date.parse(from), end = Date.parse(through);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const length = end - start + day;
  return [iso(start - length), iso(start - day)];
}

// Give the current and comparison period identical filters. Empty periods
// have no comparison baseline, even if a real session could have netted zero.
export function periodResults(rows, period, today = Date.now()) {
  if (period === 'all') return { current: rows };
  if (period === 'undated') return { current: rows.filter(row => !playDay(row)) };
  if (typeof period === 'object') {
    const { from, through } = period;
    const within = (start, end) => rows.filter(row => {
      const date = playDay(row);
      return !!date && (!start || date >= start) && (!end || date <= end);
    });
    const current = within(from, through);
    const previous = precedingDates(from, through);
    return previous ? { current, previous: within(...previous), label: 'prior period', priorDates: previous } : { current };
  }
  if (/^\d{4}$/.test(period)) {
    const inYear = year => rows.filter(row => playDay(row).startsWith(year + '-'));
    return { current: inYear(period), previous: inYear(Number(period) - 1), label: 'previous year' };
  }
  if (period.includes('-')) {
    const inMonth = month => rows.filter(row => playDay(row).startsWith(month));
    return { current: inMonth(period), previous: inMonth(previousMonth(period)), label: 'previous month' };
  }
  const end = Date.parse(iso(today)) + day;
  const range = Number(period) * day;
  const inWindow = stop => rows.filter(row => playedAt(row) >= stop - range && playedAt(row) < stop);
  return { current: inWindow(end), previous: inWindow(end - range), label: 'prior ' + period + ' days' };
}

// rows is the chronological, single-unit set from orderedLedgers. PokerNow
// turns a stack into a buy-out only when the player quits, so a stack that is
// left on the ledger counts as cashed out.
export function bankrollSummary(rows) {
  let net = 0, buyIn = 0, buyOut = 0, count = 0, wins = 0;
  let timedNet = 0, minutes = 0, timedCount = 0;
  let total = 0, peak = 0, maxDrop = 0;
  const series = [], days = new Map();
  for (const row of rows) {
    count++;
    net += row.net;
    buyIn += row.buyIn;
    buyOut += row.buyOut + row.stack;
    if (row.net > 0) wins++;
    if (timed(row)) {
      timedNet += row.net;
      minutes += row.minutes;
      timedCount++;
    }
    const date = playDay(row);
    if (!date) continue;
    total += row.net;
    peak = Math.max(peak, total);
    maxDrop = Math.max(maxDrop, peak - total);
    series.push({ row, total, drop: total - peak });
    if (!days.has(date)) days.set(date, { net: 0, count: 0 });
    const daily = days.get(date);
    daily.net += row.net;
    daily.count++;
  }
  return {
    net, buyIn, buyOut, count, wins, series, days, minutes, timedCount,
    hourly: minutes > 0 ? timedNet * 60 / minutes : null,
    maxDrop: series.length ? maxDrop : null,
    currentDrop: series.length ? peak - total : null,
  };
}

// Only names, never platform IDs, are retained in saved results. If two
// players used the same name at one table we can't safely attribute either.
export function sharedTables(rows) {
  const players = new Map();
  let ambiguous = false;
  for (const row of rows) {
    const names = new Map();
    for (const { name, net } of row.opponents || []) {
      names.set(name, names.has(name) || row.hero === name ? null : net);
    }
    for (const [name, net] of names) {
      if (!name || !Number.isFinite(net)) {
        ambiguous = true;
        continue;
      }
      if (!players.has(name)) players.set(name, { name, sessions: 0, net: 0, heroNet: 0 });
      const player = players.get(name);
      player.net += net;
      player.heroNet += row.net;
      player.sessions++;
    }
  }
  return {
    players: [...players.values()].sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name)),
    ambiguous,
  };
}
