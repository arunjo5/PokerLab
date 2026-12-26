// Playing dates come from the source. Never infer them from the time of upload.
export function timestamp(value) {
  if (value == null || value === '') return null;
  let s = String(value).trim();
  if (/^\d{14}$/.test(s)) { // PokerStars / GG header in handHistory.js
    s = s.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z');
  }
  let ms;
  if (/^\d{10}(?:\d{3})?$/.test(s)) ms = Number(s) * (s.length === 10 ? 1000 : 1);
  else {
    if (!/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/.test(s)) return null;
    const day = Date.parse(s.slice(0, 10));
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0,10) !== s.slice(0,10)) return null;
    if (s.length > 10 && !/(Z|[+-]\d\d:?\d\d)$/.test(s)) s += 'Z';
    ms = Date.parse(s.replace(' ', 'T'));
  }
  return Number.isFinite(ms) && ms >= Date.UTC(1990,0) && ms < Date.UTC(2200,0) ? new Date(ms).toISOString() : null;
}

export function handDate(h) {
  for (const obj of [h, h.events?.[0], h.events?.[0]?.payload]) {
    if (!obj) continue;
    for (const key of ['startedAt', 'playedAt', 'createdAt', 'at', 'timestamp', 'time', 'started_at', 'created_at']) {
      const at = timestamp(obj[key]);
      if (at) return at;
    }
  }
  return null;
}

export function playedTime(row) {
  // An explicit null in a mixed-date file is authoritative. The first
  // dated hand in that session cannot supply a missing per-hand timestamp.
  if (row?.playedAt !== undefined) return row.playedAt;
  if (row?.replay?.playedAt !== undefined) return row.replay.playedAt;
  // Session-only records may have a source date but never use upload time.
  return row?.session?.playedAt ?? row?.replay?.session?.playedAt ?? null;
}

export function periodBounds({ period, from, to } = {}, now = new Date()) {
  if (period === 'custom') return [from || '', to || ''];
  if (!['7','30','90'].includes(period)) return null;
  const first = new Date(now);
  first.setUTCDate(first.getUTCDate() - Number(period) + 1);
  return [first.toISOString().slice(0,10), now.toISOString().slice(0,10)];
}

export function inPeriod(row, bounds) {
  if (!bounds) return true;
  const day = playedTime(row)?.slice(0,10);
  return !!day && (!bounds[0] || day >= bounds[0]) && (!bounds[1] || day <= bounds[1]);
}
