import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { ModalDialog } from './ConfirmDialog.jsx';
import { SaveHandsDialog } from './UploadModal.jsx';
import { cleanSessionLabel, fitLabel, moneyNote, sessionName, withZone } from './sessionStats.js';
import { FREE_PICKS } from './reviewSession.js';
import { checkExisting } from './sessionArchive.js';
import { inCurrency } from './sessionScreen.js';
import { findLedgers, sameField, sameOpponents } from './ledgerData.js';
import { formatAmount, unitName } from './bankroll.js';
import { SaveWait } from './SaveWait.jsx';
import './sessionStorage.css';

const count = n => n.toLocaleString('en-US');
const result = r => '(buy-in ' + formatAmount(r.buyIn, r.unit, false) + ', net ' + formatAmount(r.net, r.unit) + ')';

// The server joins all sessions that share a hand with a new one. That is right
// for a PokerNow log, which is one game. Other files hold many tables and days.
function joinedSessions({ textHistory, sittings, report, extras = [] }, sessions = []) {
  if (!textHistory) return [];
  const found = (sittings || [{ hands: report.hands, extras }]).map(part =>
    sessions.filter(s => [...part.hands, ...part.extras].some(h => s.deals.has(h.handId))));
  return [...new Set(found.filter(list => list.length > 1).flat())];
}

export function SessionSave({ temporary, pro, onClose }) {
  const { scan: file, session, receipt, remaining, flags, stored, persist } = temporary;
  const [status, setStatus] = useState(null);
  const currency = status?.currency;
  const scan = useMemo(() => inCurrency(file, currency), [file, currency]);
  const { hands, ranked } = scan.report;
  const { extras = [], skipped = 0, other = 0 } = scan;
  const covered = hands.length + extras.length, missed = skipped + other + (scan.report.skipped || 0);
  const player = hands[0]?.seat?.name || (!scan.isAll && scan.heroLabel);
  const [typed, setName] = useState(null);
  const [selection, setSelection] = useState([]);
  const [mode, setMode] = useState(null);
  const [picking, setPicking] = useState(false);
  const [replace, setReplace] = useState(false);
  const [mine, setMine] = useState(false);
  const [agreed, agree] = useState(false);
  const [combine, setCombine] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [resumeAt, setResumeAt] = useState(null);
  const ledger = !receipt?.ledger && scan.ledger;
  const owner = !receipt?.session && scan.owner;
  // Saving links this seat to the user. It may belong to a friend, and
  // All hands only guesses that the exporter is the user.
  const self = scan.profiles?.find(p => p.isSelf);
  const added = scan.people?.find(p => p.isSelf ? self && p.profileId !== self.id :
    scan.isAll && (p.profileId || p.group) === scan.seat);
  const asking = added && !receipt?.session;
  // The open file covers one seat only, even if saving links the other one.
  const twice = self && scan.people?.some(p => p.profileId === self.id);
  // Choosing hands replaces the dialog, which then no longer knows what opened it.
  const opener = useRef(document.activeElement);
  useEffect(() => () => opener.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const ac = new AbortController();
    const { signal } = ac;
    const onWait = seconds => setResumeAt(Date.now() + seconds * 1000);
    Promise.all([
      // A saved session can consist of result-only hands. A JSON log names its game,
      // so another part of a saved game is found without a common hand.
      checkExisting([...file.report.hands, ...file.extras || []], signal, onWait, file.gameId ? file.gameKey : undefined),
      ledger ? findLedgers(ledger, signal, onWait) : null,
    ]).then(([library, found]) => {
      if (!signal.aborted) setStatus({ ...library, ...found });
    }).catch(error => { if (!signal.aborted) setStatus({ error: error.message }); });
    return () => ac.abort();
  }, [file, ledger, attempt]);
  const known = useMemo(() => {
    const map = new Map(stored);
    for (const hand of hands) if (status?.existing?.has(hand.handId)) map.set(hand.id, status.existing.get(hand.handId));
    return map;
  }, [status, stored, hands]);
  const prior = status?.prior;
  // Offer the stored name, so saving the report keeps it. An older import has it only on its replays.
  // Each sitting gets its own date, so a file with several offers only its own name.
  const older = [...status?.existing?.values() || []].find(row => row.label);
  const suggested = fitLabel(withZone(receipt?.session?.label || (scan.sittings ? sessionName({ label: session.label }) :
    status?.sessions?.find(s => !s.legacy)?.label || cleanSessionLabel(older?.label) ||
    (prior && prior.label !== ledger.label && prior.label) || sessionName(session))));
  const name = typed ?? suggested;
  const available = h => !known.has(h.id);
  const all = hands.filter(available);
  const flagged = all.filter(h => Object.values(flags.get(h.id) || {}).some(Boolean));
  const picks = (pro ? ranked : ranked.slice(0, FREE_PICKS)).filter(available);
  // A flag means keep for later, so flagged hands fill the slots the key hands leave.
  const key = picks.length > remaining ? picks :
    [...new Map([...picks, ...flagged].map(h => [h.id, h])).values()].slice(0, remaining);
  const active = mode || (all.length && all.length <= remaining ? 'all' :
    key.length && key.length <= remaining ? 'key' : 'stats');
  const rows = { all, key, chosen: selection, stats: [] }[active];
  const left = flagged.filter(h => !rows.some(r => r.id === h.id)).length;
  const entries = prior ? [prior, ...status.spare] : [];
  const otherUnit = entries.map(r => r.unit).find(unit => unit !== ledger.unit);
  // The JSON and the CSV of one game have different keys. Its hands still find the same session.
  const relinked = prior?.sessionId && prior.sessionId !== (receipt?.session?.id || scan.gameKey) &&
    !status.sessions.some(s => s.id === prior.sessionId);
  const others = status?.pro && !!prior?.opponents?.length && !sameOpponents(ledger.opponents, prior.opponents);
  const changed = prior && (entries.length > 1 || relinked || others ||
    ['net', 'stack', 'minutes', 'buyIn', 'buyOut', 'start', 'end', 'hero', 'unit']
    .some(k => !sameField(k, ledger[k], prior[k])));
  // Both results can look the same. Then name what else is different.
  const differs = (...keys) => keys.some(k => !sameField(k, ledger[k], prior[k]));
  const details = entries.length === 1 && result(prior) === result(ledger) ? [differs('hero') && 'player name',
    differs('start', 'end', 'minutes') && 'table time', differs('stack', 'buyOut') && 'chips at the table',
    relinked && 'linked session'].filter(Boolean) : [];
  const joined = useMemo(() => receipt?.session ? [] : joinedSessions(scan, status?.sessions), [receipt, scan, status]);
  const ready = status?.existing && fitLabel(name) && (!changed || replace) && (!joined.length || combine) &&
    (!asking || mine) && (!owner || agreed) &&
    rows.length <= remaining && (active !== 'chosen' || rows.length);
  function submit(e) {
    e.preventDefault();
    if (!ready) return;
    onClose();
    persist({ label: fitLabel(name), renamed: fitLabel(name) !== fitLabel(suggested), selection: rows, prior, spare: status.spare, known,
      replaces: known.size > 0 || status.sessions?.length > 0, linkSelf: !!added?.profileId, currency });
  }
  if (picking) return <SaveHandsDialog choosing scan={{ ...scan, rows: hands }} stored={known}
    flags={flags} maxHands={remaining} initialSelection={selection} onClose={() => setPicking(false)}
    onConfirm={chosen => { setSelection(chosen); setMode('chosen'); setPicking(false); }}/>;

  function option(value, title, n) {
    const disabled = value !== 'stats' && value !== 'chosen' && (!n || n > remaining);
    return <label className="ss-option" key={value}>
      <input type="radio" disabled={disabled} name="retention" value={value} checked={active === value}
        onChange={() => setMode(value)}/>
      <span>{title}</span>
      <small>{n > remaining ? count(n - remaining) + ' over limit' : count(n)}</small>
    </label>;
  }
  return <ModalDialog title="Save session" className="ss-modal" onCancel={onClose}>
    <form onSubmit={submit}>
      <header><h2>Save session</h2>
        <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}><X size={18}/></button>
      </header>
      <p>Your report covers {missed ? count(covered) + ' of the ' + count(covered + missed) + ' hands' :
        covered === 1 ? 'the one hand' : 'all ' + count(covered) + ' hands'} you played{player && <> as <strong>{player}</strong></>}{scan.firstHand > 1 && ' from hand #' + scan.firstHand + ' on'}.
        {scan.sittings && ` They come from ${count(scan.sittings.length)} sittings. Each new one becomes its own session, with its date after the name.`}
        {extras.length > 0 && ' ' + moneyNote(extras.length)}
        {!!scan.table?.length && ' Player stats cover ' + count(scan.table.length) + (scan.table.length === 1 ? ' deal' : ' deals') + ' at the table.'}
        {ledger && ' The ledger goes to Bankroll.'}</p>
      {owner && <label className="ss-replace"><input type="checkbox" checked={agreed} onChange={e => agree(e.target.checked)}/>
        This file shows the hole cards of {owner}. Count {scan.heroLabel}’s hands as my own results.</label>}
      {asking && <>
        <label className="ss-replace"><input type="checkbox" checked={mine} onChange={e => setMine(e.target.checked)}/>
          I played as {added.name}. Count this ID as me from now on.</label>
        <p>{self && 'You’re saved as ' + self.name + ' so far. '}If {added.name} is someone else, import the file again and choose your own seat or “I didn’t play”.
          {twice && ' If you used both IDs in this game, import it again after saving to add up both seats.'}</p>
      </>}
      <label className="ss-field">Session name
        <input required maxLength={100} value={name} disabled={!!receipt?.session} onChange={e => setName(e.target.value)}/>
      </label>
      {!status ? <p role="status">Checking your library… {resumeAt && <SaveWait resumeAt={resumeAt} action="Continues"/>}</p> : status.error ?
        <p role="alert">{status.error} <button type="button" className="link-btn" onClick={() => {
          setStatus(null); setResumeAt(null); setAttempt(n => n + 1);
        }}>Retry</button></p> : <>
        {changed && <label className="ss-replace"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)}/>
          {entries.length > 1 ? 'Replace the ' + entries.length + ' bankroll entries for this game, ' : 'Update the existing bankroll entry for '}
          {entries.map(r => r.label + ' ' + result(r)).join(' and ')}{entries.length > 1 && ','} with this ledger {result(ledger)}.
          {otherUnit && ` This changes ${entries.length > 1 ? 'the unit' : 'it'} from ${unitName(otherUnit)} to ${unitName(ledger.unit)}.`}
          {details.length > 0 && ' This changes the ' + details.join(' and the ') + '.'}
          {others && ' It also replaces the other players’ results.'}</label>}
        {!!joined.length && <label className="ss-replace"><input type="checkbox" checked={combine} onChange={e => setCombine(e.target.checked)}/>
          Combine {joined.length} saved sessions: {joined.slice(0, 4).map(s => s.label || 'Session').join(', ') + (joined.length > 4 ? '…' : '.')} This file has hands from each of them. This can’t be undone.</label>}
        {scan !== file && <p>This log names no currency, so its hands are saved in {currency}, like the ones you already have. To change that, import the log with its ledger.</p>}
        <fieldset>
          <legend>Replays to keep</legend>
          {option('all', 'All my hands', all.length)}
          {option('key', (pro ? 'Key hands' : 'Key hands · up to ' + FREE_PICKS) + (key.length > picks.length ? ' + flagged' : ''), key.length)}
          <button className={'ss-option ss-choose' + (active === 'chosen' ? ' selected' : '')}
            type="button" disabled={!all.length || !remaining} onClick={() => setPicking(true)}>
            <span>Choose hands</span><small>{selection.length ? count(selection.length) : 'Preview'}</small><ChevronRight size={15}/>
          </button>
          {option('stats', 'Statistics only', 0)}
        </fieldset>
        {left > 0 && <p role="status">{count(left)} flagged {left === 1 ? 'hand' : 'hands'} won’t be saved.</p>}
        <p>{known.size > 0 && count(known.size) + ' already saved. '}
          {remaining ? count(remaining) + (remaining === 1 ? ' slot' : ' slots') + ' available.' : 'Your library is full.'} Only new replays count toward the hand limit. Your selection won’t change your stats or score.
          {!scan.table?.length && ' Opponent stats use only the replays you keep.'}</p>
      </>}
      <footer><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={!ready}>Save session</button></footer>
    </form>
  </ModalDialog>;
}
