import { apiCall, jsonBody } from './api.js';
import { isDeal, isHoldemDeal } from './pokernowImport.js';
import { dealtIn } from './handFormat.js';

const words = s => (s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// The server refuses control and direction characters and half an emoji.
export const clean = s => String(s || '').trim().slice(0, 80)
  .replace(/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/gu, '').trim();
const generic = /^(guest|player|anonymous|unknown)\d*$/i;
export const OBSERVE = '__observe__';

export async function privateKey(account, type, value) {
  const source = JSON.stringify(['PokerNow', account, type, value]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export function byReference(profiles) {
  return new Map(profiles.flatMap(p => p.refs.map(r => [r.ref, p])));
}

// Review may still hold the same table in memory when a player is reset
// from Analytics. Keep its decisions and unsaved hands, but prevent that
// view (including a retry or later replay save) from rebuilding old reads.
export function resetImportedOpponents(current, affected, directory) {
  const { scan } = current;
  const masked = new Map();
  function hide(row) {
    if (!row.replay) return row;
    const replay = row.replay;
    if (!masked.has(replay)) {
      const hidden = new Set(replay.hiddenOpponents || []);
      replay.setup.seats.forEach((_,i) => {
        if (!affected || affected.has(replay.refs?.[i])) hidden.add(i);
      });
      masked.set(replay, hidden.size ? { ...replay, hiddenOpponents:[...hidden] } : replay);
    }
    return { ...row, replay:masked.get(replay) };
  }
  const report = scan.report && { ...scan.report, hands:scan.report.hands.map(hide), ranked:scan.report.ranked.map(hide) };
  const people = scan.people?.filter(p => p.isSelf || (affected && !affected.has(p.ref)));
  const kept = new Set(people?.map(p => p.ref));
  const sameHand = scan.sameHand?.map(hand => hand.filter(ref => kept.has(ref)));
  const saveIssue = current.saveIssue && { ...current.saveIssue,
    options:{ ...current.saveIssue.options, selection:current.saveIssue.options.selection.map(hide) } };
  const failure = current.failure && { ...current.failure, failed:current.failure.failed.map(hide) };
  return { directory, saveIssue, failure, scan:{ ...scan, people, sameHand, report,
    rows:scan.rows.map(hide), table:scan.table?.map(hide) } };
}

export async function directoryRequest(body, signal, onWait) {
  const response = await apiCall('/api/players', { signal, retryLimit: signal ? 2 : 0, onWait, ...(body && { method: 'POST', ...jsonBody(body) }) });
  if (!response.ok || !Array.isArray(response.profiles)) {
    const { error, status, code } = response;
    throw Object.assign(new Error(error || 'Could not load player profiles.'), { status, code });
  }
  return response;
}

// Names can suggest a match, never establish one. Exclude every ID that
// shared a deal, including earlier seats of an already-linked person.
export function suggestion(person, profiles) {
  const names = person.aliases.map(words).filter(n => n.length >= 3 && !generic.test(n));
  const candidates = profiles.filter(p => {
    if (p.refs.some(r => person.conflicts.has(r.ref))) return false;
    return [p.name, ...p.refs.flatMap(r => r.aliases)].some(s => {
      const n = words(s);
      if (n.length < 3 || generic.test(n)) return false;
      return names.some(a => a === n || (n.replace(/\d+$/, '').length >= 4 &&
        a.replace(/\d+$/, '') === n.replace(/\d+$/, '')));
    });
  });
  return candidates.length === 1 ? candidates[0] : null;
}

export async function prepareDirectory(log, ledger, account, signal) {
  const people = new Map();
  function remember(p) {
    if (p?.id == null || !String(p.id).trim()) return;
    const id = String(p.id);
    if (!people.has(id)) people.set(id, { id, aliases: new Set(), conflicts: new Set() });
    if (clean(p.name)) people.get(id).aliases.add(clean(p.name));
  }
  const deals = new Map(), seated = (log?.rawHands || []).filter(isDeal).map(h => ({ holdem: isHoldemDeal(h),
    ids: h.players.filter(p => p && typeof p.name !== 'object' && dealtIn(p) && p.id != null) }));
  for (const { holdem, ids } of seated) if (holdem) ids.forEach(remember);
  // An Omaha hand names no new players, but it also shows who sat together.
  for (const { ids } of seated) {
    const group = ids.map(p => String(p.id)).filter(k => people.has(k)).sort();
    if (group.length > 1) deals.set(JSON.stringify(group), group);
  }
  for (const p of ledger?.players || []) remember(p);
  const [{ profiles, unavailable }] = await Promise.all([
    directoryRequest(null, signal).catch(() => ({ profiles: [], unavailable: true })),
    ...Array.from(people.values(), async p => { p.ref = await privateKey(account, 'player', p.id); }),
  ]);
  signal?.throwIfAborted();
  const index = byReference(profiles);
  const sameHand = [...deals.values()].map(group => {
    const refs = group.map(id => people.get(id).ref);
    for (const id of group) for (const ref of refs) people.get(id).conflicts.add(ref);
    return refs;
  });
  for (const p of people.values()) {
    p.aliases = [...p.aliases].slice(-20);
    p.name = clean(log?.players?.find(r => String(r.id) === p.id)?.name) || p.aliases.at(-1) || 'Unknown';
    p.profile = index.get(p.ref);
    if (!p.profile) p.maybe = suggestion(p, profiles);
  }
  return { people, profiles, sameHand, unavailable };
}

// Manage players separates stored links and lists the end of each private
// reference. A choice made in this dialog can be changed above the message.
function sharedHand(a, b) {
  const stored = a.profile && b.profile;
  const [one, two] = [a, b].map(p => p.name + ' (…' + (stored ? p.ref.slice(-6) : p.id.slice(-5)) + ')');
  return one + ' and ' + two + ' shared a hand, ' + (stored
    ? 'but both are linked to ' + a.profile.name + (a.profile.isSelf ? ' (you)' : '') +
      '. Separate them under Analytics, Opponents, Manage players, then import this file again.'
    : 'so they can’t be the same player. Change one of the matches above.');
}

export function assignments(directory, edits = {}) {
  const members = new Map();
  if (!directory) return members;
  for (const p of directory.people.values()) {
    const edit = edits[p.ref];
    const profile = p.profile || directory.profiles.find(v => v.id === edit?.target);
    const peer = directory.people.get(edit?.peer);
    const anchor = peer || p;
    const name = profile?.name || clean(edits[anchor.ref]?.name) || anchor.name;
    members.set(p.id, { ref: p.ref, aliases: p.aliases, name, group: profile?.id || anchor.ref,
      profileId: profile?.id, isSelf: !!profile?.isSelf });
  }
  const people = new Map(Array.from(directory.people.values(), p => [p.ref, p]));
  for (const group of directory.sameHand) {
    const seen = new Map();
    for (const ref of group) {
      const p = people.get(ref), key = members.get(p.id).group;
      if (seen.has(key)) throw new Error(sharedHand(seen.get(key), p));
      seen.set(key, p);
    }
  }
  return members;
}

export function identifyPlayers(members, selected, observe = false) {
  const me = members.get(String(selected));
  return [...members.values()].map(p => {
    const self = p.isSelf || (!observe && me?.group === p.group);
    return { ref: p.ref, aliases: p.aliases, name: p.name, isSelf: self,
      ...(p.profileId ? { profileId: p.profileId } : { group: p.group }) };
  });
}

// The name in this file, if the player is saved under another one.
export const nickname = (p, member) => member && clean(member.name) !== clean(p.name) ? clean(p.name) : undefined;

export function groupPlayers(list, members) {
  const grouped = new Map();
  for (const p of list) {
    const member = members.get(String(p.id));
    if (!member) { grouped.set(p.id, p); continue; }
    const row = grouped.get(member.group);
    if (row) {
      row.count += p.count;
      row.ids.push(p.id);
    } else grouped.set(member.group, { ...p, name: member.name, nick: nickname(p, member), ids: [p.id], self: member.isSelf });
  }
  return [...grouped.values()];
}

export async function loadObservations(signal, session) {
  const hands = [];
  const seen = new Set();
  let cursor;
  do {
    const params = new URLSearchParams();
    if (session) params.set('sessionId', session);
    if (cursor) params.set('cursor', cursor);
    const r = await apiCall('/api/observations' + (params.size ? '?' + params : ''), { signal, retryLimit: 2 });
    if (!r.ok || !Array.isArray(r.hands)) throw new Error(r.error || 'Could not read table observations.');
    // Overlapping imports share one physical row. In a session view every
    // returned hand belongs to this session, even when another saw it first.
    hands.push(...(session ? r.hands.map(row => ({ ...row, sessionId:session })) : r.hands));
    cursor = r.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Could not finish loading table observations.');
    seen.add(cursor);
  } while (cursor && !signal.aborted);
  return hands;
}

// The same key is shared by a saved replay and an observation. Avoid a
// second count even when the original file is re-exported under another name.
export async function markHands(rows, account, signal) {
  for (let start = 0; start < rows.length; start += 200) {
    signal.throwIfAborted();
    await Promise.all(rows.slice(start, start + 200).map(async row => {
      const r = row.replay;
      const source = row.handId || [row.number, r.playedAt, r.refs, r.setup.bb,
        r.setup.seats.map(s => s.stack), r.actions, r.board];
      r.observationKey = await privateKey(account, 'hand', source);
      row.handId ||= 'pn:' + r.observationKey;
    }));
  }
}
