import { PlayerMatch } from './PlayerMatch.jsx';
import { assignments, groupPlayers, identifyPlayers, markHands, privateKey, OBSERVE, prepareDirectory } from './playerDirectory.js';
import { handDate, playedTime, sittings, timestamp } from './historyDates.js';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Eye } from 'lucide-react';
import { PickerDialog } from './Pickers.jsx';
import { Backdrop } from './Backdrop.jsx';
import { HandPreview, PreviewCards } from './HandPreview.jsx';
import { isDeal, isHoldemDeal, parsePokerNowLog } from './pokernowImport.js';
import { parsePokerNowCsv, isPokerNowCsv } from './pokernowCsv.js';
import { parseHandHistory, isHandHistoryText } from './handHistory.js';
import { screenFile } from './sessionScreen.js';
import { isLedger, parseLedger, ledgerSummary, linkedLedger, matchLedger } from './ledgerImport.js';
import { LedgerImportPanel } from './LedgerImportPanel.jsx';

const MAX_BYTES = 25 * 1024 * 1024;
const ALL_PLAYERS = '__all__';
const PAGE = 60;
const defaultMoney = { currency: '$', major: false };

const fileLimit = 'Import one hand history at a time. A PokerNow log can be paired with its ledger.';
const english = 'PokerStars and GGPoker files must be in English.';
const logError = "This doesn't look like a hand history. Export the hand log from PokerNow, PokerStars or GGPoker and try again. " + english;

function parseUpload(text, file) {
  const fileName = file.name || 'log';
  if (isLedger(text)) return { ledger: { ...parseLedger(text), fileName } };
  try {
    // Detect content first. PokerNow's action log and its ledger are both CSV.
    const other = isHandHistoryText(text);
    const csv = !text.startsWith('{') && (isPokerNowCsv(text) || /\.(csv|txt)$/i.test(fileName) || file.type === 'text/csv');
    const parsed = other ? parseHandHistory(text) : csv ? parsePokerNowCsv(text) : parsePokerNowLog(text);
    if (!Array.isArray(parsed?.rawHands)) throw new Error('NOT_POKERNOW');
    return { log: { ...parsed, fileName, file, other } };
  } catch (e) {
    throw new Error(e.message === 'NOT_JSON' ? "We couldn't read that file — make sure it's an unedited export." : logError);
  }
}

// Older PokerStars files and some tools use Windows-1252. Read as UTF-8, such
// a file has replacement characters and no accent or currency sign left.
const wrongEncoding = text => text.includes('\uFFFD') && !/[\u0080-\uFFFC]/.test(text);

function readFile(file, ref) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    ref.current = reader;
    let again = false;
    reader.onload = () => {
      const text = String(reader.result);
      if (again || !wrongEncoding(text)) return resolve(text.trimStart());
      again = true;
      reader.readAsText(file, 'windows-1252');
    };
    reader.onerror = () => reject(new Error('Could not read that file. Try again.'));
    reader.onabort = () => reject(new Error('Cancelled'));
    reader.readAsText(file);
  });
}

// File intake never writes to history. Only the separate save picker has a cap.
function UploadModal({ open, file, onClose, onScreen, replacing, account }) {
  const [directory, setDirectory] = useState(null);
  const [edits, setEdits] = useState({});
  const [manual, setManual] = useState('');
  const [warning, setWarning] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [ledger, setLedger] = useState(null);
  const [money, setMoney] = useState(defaultMoney);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState(null);
  const [parsed, setParsed] = useState(null);        // { exportHeroId, players, rawHands }
  const [heroId, setHeroId] = useState(null);        // the player the user picked
  const [progress, setProgress] = useState(null);
  const fileInputRef = useRef(null);
  const readerRef = useRef(null);
  const request = useRef(null);

  useEffect(() => {
    if (!open) return;
    setIsDragging(false);
    reset();
    const again = file && setTimeout(() => handleFiles([file]));
    return () => {
      clearTimeout(again);
      readerRef.current?.abort();
      readerRef.current = null;
      request.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const fileName = parsed?.fileName || ledger?.fileName;
  const resolved = useMemo(() => {
    try {
      const members = assignments(directory, edits);
      return { members, sheet: linkedLedger(ledger, members) };
    } catch (e) {
      return { members: new Map(), sheet: ledger, error: e.message };
    }
  }, [directory, edits, ledger]);
  const { members, sheet } = resolved;
  const players = groupPlayers(parsed?.players || [], members);
  const names = new Map();
  for (const p of players) names.set(p.name, (names.get(p.name) || 0) + 1);
  const knownSelf = parsed ? players.find(p => p.self) :
    sheet?.players.find(p => members.get(String(p.id))?.isSelf);
  // The exporter might be a friend. Their ID can seed a local review,
  // but only a confirmed Save session may link it to the account.
  // Without the saved players nothing tells them apart from the user.
  const differentOwner = !knownSelf && (directory?.unavailable || directory?.profiles.some(p => p.isSelf) ||
    members.get(String(parsed?.exportHeroId))?.profileId != null);
  // Someone who only watched can export the log too.
  const exporter = parsed?.players.some(p => p.id === parsed.exportHeroId) ? parsed.exportHeroId : null;
  const pivot = knownSelf?.id ?? (differentOwner ? null : exporter);
  // Files joined from two accounts deal cards to two names.
  const also = players.filter(p => p.id !== pivot && parsed.owners?.includes(p.id)).map(p => p.name);
  const missingDate = useMemo(() => parsed?.rawHands.some(h => isHoldemDeal(h) && !handDate(h)), [parsed]);
  const totalHands = useMemo(() => parsed?.rawHands.filter(isHoldemDeal).length || 0, [parsed]);
  const otherGames = !totalHands && parsed ? parsed.rawHands.filter(isDeal).length : 0;
  const phase = reading ? 'reading' : heroId != null ? 'screening' : ledger ? 'ledger' :
    !parsed ? 'drop' : !players.length ? 'empty' : 'player';

  async function handleFiles(list) {
    const files = Array.from(list || []);
    if (!files.length || reading || heroId != null) return;
    if (files.length + Number(!!parsed) + Number(!!ledger) > 2) {
      setFileError(fileLimit);
      return;
    }
    for (const file of files) {
      const name = file.name || 'log';
      if (!/\.(json|csv|txt)$/i.test(name) && !['application/json', 'text/csv', 'text/plain'].includes(file.type)) {
        const ext = name.includes('.') ? name.split('.').pop().toUpperCase() : 'unknown';
        setFileError(`That's a .${ext} file — hand histories are .json, .csv or .txt. Drop one of those instead.`);
        return;
      }
      if (file.size > MAX_BYTES) {
        setFileError('That file is unexpectedly large. Choose a file up to 25 MB.');
        return;
      }
    }
    let log = parsed;
    let sheet = ledger;
    setFileError(null);
    setReading(true);
    try {
      for (const file of files) {
        const contents = await readFile(file, readerRef);
        if (!readerRef.current) return;
        const result = parseUpload(contents, file);
        if ((log && result.log) || (sheet && result.ledger)) throw new Error(fileLimit);
        log ||= result.log;
        sheet ||= result.ledger;
      }
      if (log?.other && sheet) throw new Error('A PokerNow ledger can only be paired with a PokerNow log.');
      await loadFiles(log, sheet);
    } catch (e) {
      if (readerRef.current) setFileError(e.message);
    } finally {
      if (readerRef.current) setReading(false);
      readerRef.current = null;
    }
  }

  async function loadFiles(log, sheet) {
    setDirectory(null);
    setWarning('');
    if (account && !log?.other && (log || sheet)) {
      const controller = new AbortController();
      request.current = controller;
      try {
        const next = await prepareDirectory(log, sheet, account, controller.signal);
        if (controller.signal.aborted) return;
        setDirectory(next);
      } catch {
        if (controller.signal.aborted) return;
        setWarning('Player matching unavailable. You can still review hands.');
      }
    }
    setParsed(log);
    setLedger(sheet);
    // The choice belongs to one ledger file. Keep it while other files come and go.
    if (sheet !== ledger) setMoney(defaultMoney);
  }

  async function reload(without) {
    setReading(true);
    setEdits({});
    setFileError(null);
    await loadFiles(without === 'log' ? null : parsed, without === 'ledger' ? null : ledger);
    setReading(false);
  }

  function onDrop(e) {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer?.files);
  }

  async function pickPlayer(id, selection) {
    if (resolved.error) return;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    const { signal } = controller;
    setFileError(null);
    setHeroId(id);
    setProgress({ done: 0, total: totalHands });
    try {
      const summary = selection && await ledgerSummary(sheet, selection.player, selection.unit, selection.scale);
      if (signal.aborted) return;
      if (summary && !summary.start && timestamp(manual)) {
        summary.start = timestamp(manual);
        if (summary.end && summary.start > summary.end) {
          setHeroId(null);
          setFileError('The playing date must be on or before the end of the session.');
          return;
        }
      }
      if (!parsed) {
        onScreen({ fileName, ledger: summary, ledgerOnly: true });
        return;
      }
      const observe = id === OBSERVE || (id === ALL_PLAYERS && !!differentOwner);
      const selected = id === ALL_PLAYERS ? pivot : id;
      const tableStart = observe && sheet && !matchLedger(parsed, sheet).error &&
        sheet.players.map(p => p.start).filter(Boolean).sort()[0];
      const fallback = timestamp(parsed.startedAt) || summary?.start || tableStart || timestamp(manual);
      const identity = { members, observe, fallback, gameId: parsed.gameId };
      // The hands use the currency chosen for their ledger.
      const rawHands = selection ? parsed.rawHands.map(h => ({ ...h, currency: selection.unit })) : parsed.rawHands;
      const scan = await screenFile({ ...parsed, rawHands, exportHeroId: pivot }, id, {
        identity,
        signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      if (signal.aborted) return;
      // Some files hold nothing but bomb pots or All-In or Fold hands.
      const own = [...scan.report?.hands || [], ...scan.extras];
      if (!own.length && (summary || !scan.rows.length)) {
        setHeroId(null);
        setFileError(summary ? 'No playable hands for this player. Remove the hand log to open just the ledger.' :
          'No usable hands for this selection. Choose a different player or file.');
        return;
      }
      const isAll = id === ALL_PLAYERS;
      const heroLabel = isAll ? 'All players' : players.find(p => p.id === id)?.name;
      // A text history shows whose it is, so saving another seat needs a question.
      const owner = !isAll && parsed.owners?.length && !parsed.owners.includes(id) ? parsed.exportHeroId : null;
      if (scan.table?.length) await markHands(scan.table, account, signal);
      if (members.size && scan.sides?.length) scan.sides = await Promise.all(scan.sides.map(id => privateKey(account, 'hand', id)));
      if (signal.aborted) return;
      // Screening copies rows before the table receives its private keys.
      // Give the report, replay and observation the same durable identity.
      if (account && own.length) {
        const source = new Map(scan.rows.map(row => [row.id, row]));
        for (const hand of scan.report.hands) {
          const row = source.get(hand.id);
          if (!row.handId || row.handId.length > 100) {
            const { setup, actions, board, playedAt } = row.replay;
            row.handId = 'hand:' + await privateKey(account, 'deal', row.handId || [
              parsed.gameId, row.number, playedAt, setup.bb, setup.seats.map(s => s.stack), actions, board,
            ]);
          }
          hand.handId = row.handId;
        }
        const sessionId = async key => 's' + await privateKey(account, 'session', key);
        // A report covers one player, so two players of a game never share a session.
        scan.gameKey = await sessionId(parsed.gameId ? [parsed.gameId, String(selected)] : own[0].handId);
        // Unlike a PokerNow log, a text history can hold many tables and days.
        // Hands that count for money only belong to the sitting they were dealt in.
        const played = [...own].sort((a, b) => Date.parse(playedTime(a)) - Date.parse(playedTime(b)));
        const groups = parsed.other ? sittings(played) : [];
        if (groups.length > 1) scan.sittings = await Promise.all(groups.map(async rows => ({
          id: await sessionId(rows[0].handId), at: playedTime(rows[0]),
          hands: rows.filter(r => r.replay), extras: rows.filter(r => !r.replay),
        })));
        signal.throwIfAborted();
      }
      const people = identifyPlayers(members, selected, observe || isAll);
      // A long PokerNow log starts part way through the game.
      const firstHand = parsed.other ? 1 : parsed.rawHands.reduce((n, h) => Math.min(n, parseInt(h?.number, 10) || n), Infinity);
      onScreen({ ...scan, gameId: parsed.gameId, textHistory: !!parsed.other, file: parsed.file, fileName, isAll, heroLabel, owner, people, firstHand,
        seat: members.get(String(selected))?.group,
        sameHand: directory?.sameHand, profiles: directory?.profiles, ...(summary && { ledger: summary }) });
    } catch (err) {
      if (signal.aborted) return;
      setHeroId(null);
      setFileError(selection && err.message?.startsWith('The ledger') ? err.message : 'Could not screen this session. Please try again.');
    }
  }

  function reset() {
    setDirectory(null);
    setWarning('');
    setEdits({});
    setManual('');
    setParsed(null);
    setHeroId(null);
    setLedger(null);
    setReading(false);
    setFileError(null);
  }

  if (!open) return null;

  return (
    <Backdrop onClose={onClose} onDragOver={e => e.preventDefault()} onDrop={onDrop}>
      <PickerDialog className="share-modal upload-modal" label="Import hand history" onClose={onClose}>
        <div className="share-head">
          <div>
            <div className="auth-title">Import hand history</div>
            <div className="auth-sub">
              Choose your player to review a session. Only hands you save go to your library.
              {replacing && ' A new session will replace your current unsaved review.'}
            </div>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="share-body">
          <input type="file" multiple hidden ref={fileInputRef}
            accept=".json,.csv,.txt,application/json,text/csv,text/plain"
            onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}/>
          {phase === 'reading' && <p role="status">Reading files…</p>}
          {(phase === 'player' || phase === 'ledger') && <>
            {warning && <p className="li-hint">{warning}</p>}
            {directory?.unavailable && <p role="alert" className="upload-error">Your saved players couldn’t be loaded, so we can’t tell which seat is yours.
              <button className="link-btn" onClick={() => reload()}>Try again</button></p>}
            <PlayerMatch directory={directory} edits={edits} change={setEdits} ledgerOnly={!parsed}/>
            {resolved.error && <p role="alert" className="upload-error">{resolved.error}</p>}
            {(missingDate && !timestamp(parsed.startedAt) || sheet?.players.some(p => !p.start)) && <label className="pl-missing">Missing dates
              <input type="date" aria-label="Fallback playing date" value={manual} onChange={e => setManual(e.target.value)}/>
              <small>Optional · after file and ledger dates</small></label>}
            {parsed && directory?.people.size > 0 && <button className="link-btn pl-watch" onClick={() => pickPlayer(OBSERVE)}>I didn’t play · Study opponents only</button>}
          </>}
          {phase === 'ledger' && <LedgerImportPanel ledger={sheet} log={parsed} pivot={pivot} pick={pickPlayer}
            money={money} setMoney={setMoney}
            add={() => fileInputRef.current?.click()} reset={reset}
            remove={reload}/>}
          {phase === 'drop' && (
            <DropZone
              isDragging={isDragging}
              hasError={!!fileError}
              fileInputRef={fileInputRef}
              setIsDragging={setIsDragging}
            />
          )}

          {fileError && (
            <div className="upload-error" role="alert">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><path d="M12 16.5v.01" />
              </svg>
              <span>{fileError}</span>
            </div>
          )}

          {phase === 'drop' && <p className="li-hint">You can also drop a PokerNow ledger CSV on its own or alongside your hand log. Up to 25 MB per file.</p>}

          {phase === 'empty' && (
            <>
              <div className="upload-empty">
                <div className="upload-empty-icon">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 4h16v4H4z" /><path d="M4 10h16v10H4z" /><path d="M9 14h6" />
                  </svg>
                </div>
                <div className="upload-empty-title">{otherGames > 0 ? 'No hands to review' : 'No hands found'} in this file</div>
                <div className="upload-empty-sub">
                  {otherGames > 0 ? `This file has ${otherGames.toLocaleString('en-US')} hand${otherGames === 1 ? '' : 's'} of other games. PokerLab reviews no-limit Texas Hold’em.` : `
                  We read the file fine, but it didn't contain any complete hands.
                  Make sure you exported the full hand log.${parsed.other ? ' ' + english : ''}`}
                </div>
              </div>
              <div className="upload-foot">
                <span className="upload-foot-info">{fileName}</span>
                <div className="upload-foot-actions">
                  <button className="btn btn-ghost" onClick={reset}>Choose another file</button>
                </div>
              </div>
            </>
          )}

          {phase === 'player' && (
            <>
              <div className="upload-found">
                <span className="check">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                </span>
                <span><b>{players.length}</b> player{players.length === 1 ? '' : 's'} in this log</span>
                <button className="reset-link" onClick={reset} style={{ marginLeft: 'auto' }}>Different file</button>
              </div>

              {!parsed.other && <button className="link-btn li-add" onClick={() => fileInputRef.current?.click()}>
                Add PokerNow ledger CSV
              </button>}
              <div className="upload-hands" style={{ marginBottom: 2 }}>
                <div className="upload-hands-scroll">
                  <button className="upload-player-row upload-player-all" onClick={() => pickPlayer(ALL_PLAYERS)}>
                    <span className="upload-player-name">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
                        <rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" />
                      </svg>
                      All hands{differentOwner && ' · Observe only'}
                    </span>
                    <span className="upload-player-count">{totalHands} hand{totalHands === 1 ? '' : 's'}</span>
                    <span className="upload-player-go" aria-hidden="true">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 6l6 6-6 6" />
                      </svg>
                    </span>
                  </button>
                </div>
              </div>

              <div className="upload-label">
                <span>Or choose your seat</span>
                <span className="count">personal review</span>
              </div>
              <div className="upload-hands">
                <div className="upload-hands-scroll">
                  {players.map((p) => (
                    <PlayerRow
                      key={p.id}
                      player={p} duplicate={names.get(p.name) > 1}
                      isYou={p.self || p.id === pivot || p.ids?.includes(pivot)}
                      onPick={() => pickPlayer(p.id)}
                    />
                  ))}
                </div>
              </div>
              {also.length > 0 && <p className="li-hint">
                This file also shows the hole cards of {also.slice(0, 3).join(', ')}{also.length > 3 && '…'}. If that’s you too, import it again and choose that name.</p>}

              <div className="upload-foot">
                <span className="upload-foot-info">Choose a player to start screening</span>
                <div className="upload-foot-actions">
                  <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
                </div>
              </div>
            </>
          )}


          {phase === 'screening' && !parsed && <p role="status">Preparing ledger…</p>}
          {phase === 'screening' && parsed && <div className="upload-progress" role="status">
            Screening {progress.done.toLocaleString()} of {progress.total.toLocaleString()} hands…
            <progress aria-label="Hands screened" value={progress.done} max={progress.total}/>
            <button className="btn btn-ghost" onClick={() => {
              request.current.abort();
              setHeroId(null);
            }}>Cancel</button>
          </div>}
        </div>
      </PickerDialog>
    </Backdrop>
  );
}

function SaveHandsDialog({ scan, maxHands, onClose, onConfirm, stored, flags, choosing = false, initialSelection = [] }) {
  const { heroLabel, skipped, isAll, rows } = scan;
  const hands = useMemo(() => rows.filter(h => !stored?.has(h.id)), [rows, stored]);
  const [selected, setSelected] = useState(() => {
    const available = new Map(hands.map(h => [h.id, h]));
    return initialSelection.map(h => available.get(h.id)).filter(Boolean);
  });
  const [preview, setPreview] = useState(null);
  const [entryError, setEntryError] = useState(null);
  const [inputValue, setInputValue] = useState('');
  const [page, setPage] = useState(0);
  const numInputRef = useRef(null);
  const scroll = useRef(null);
  const [minNum, maxNum] = useMemo(() => [
    hands.reduce((n, h) => Math.min(n, h.number), Infinity),
    hands.reduce((n, h) => Math.max(n, h.number), -Infinity),
  ], [hands]);
  const atCap = selected.length >= maxHands;
  const full = `You can add up to ${maxHands} ${maxHands === 1 ? 'hand' : 'hands'}.`;
  const picked = useMemo(() => new Set(selected), [selected]);
  const marked = useMemo(() => flags?.size
    ? hands.filter(h => Object.values(flags.get(h.id) || {}).some(Boolean)) : [], [hands, flags]);

  // Select actual rows, so repeated hand numbers remain independently selectable.
  // Bound ranges by the file contents, even for a very large pasted upper bound.
  function processInput(raw) {
    const working = new Set(selected);
    const notFound = [];
    let capHit = false;
    const tokens = String(raw).match(/\d+(?:-\d+)?/g);
    if (!tokens) {
      if (raw.trim()) setEntryError('Enter a hand number, e.g. ' + (hands[0]?.number ?? 1) + '.');
      return;
    }
    for (const token of tokens) {
      if (working.size >= maxHands) { capHit = true; break; }
      const [a, b = a] = token.split('-').map(Number);
      const matches = hands.filter(h => h.number >= Math.min(a, b) && h.number <= Math.max(a, b))
        .sort((x, y) => x.number - y.number);
      if (!matches.length) notFound.push(token);
      for (const hand of matches) {
        if (working.has(hand)) continue;
        if (working.size >= maxHands) { capHit = true; break; }
        working.add(hand);
      }
    }
    setSelected([...working]);
    setInputValue('');
    if (notFound.length) {
      setEntryError(`Hand${notFound.length > 1 ? 's' : ''} ${notFound.map((x) => '#' + x).join(', ')} not in ${isAll ? 'this log' : `${heroLabel || 'this player'}'s hands`}.`);
    } else if (capHit) {
      setEntryError(full);
    } else {
      setEntryError(null);
    }
  }

  function onInputKeyDown(e) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      processInput(inputValue);
    } else if (e.key === 'Backspace' && inputValue === '' && selected.length) {
      setSelected((s) => s.slice(0, -1));
      setEntryError(null);
    }
  }

  function removeChip(hand) {
    setSelected(items => items.filter(h => h !== hand));
    setEntryError(null);
  }

  function toggleHand(hand) {
    if (picked.has(hand)) return removeChip(hand);
    if (atCap) {
      setEntryError(full);
      return;
    }
    setEntryError(null);
    setSelected(items => [...items, hand]);
  }

  function selectMany(source) {
    const recent = [...source].sort((a, b) => b.number - a.number).slice(0, maxHands).reverse();
    setSelected(recent);
    setEntryError(source.length > maxHands
      ? `Added the ${maxHands} most recent of ${source.length} hands (max ${maxHands}).` : null);
  }

  function clearSelected() {
    setSelected([]);
    setEntryError(null);
  }

  function goTo(next) {
    setPage(next);
    if (scroll.current) scroll.current.scrollTop = 0;
  }

  return (
    <Backdrop onClose={onClose}>
      <PickerDialog className="share-modal upload-modal save-hands" onClose={onClose} label={choosing ? 'Choose replays' : 'Save hands'}>
        <div className="share-head">
          <div>
            <div className="auth-title">{choosing ? 'Choose replays' : 'Save to library'}</div>
            <div className="auth-sub">Room for {maxHands.toLocaleString()} more {maxHands === 1 ? 'hand' : 'hands'}. {choosing ? 'Your stats include the full session.' : 'Existing hands won’t be replaced.'}</div>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="share-body">
          <div className="upload-found">
            <span className="check">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </span>
            <span><b>{heroLabel}</b> · {hands.length.toLocaleString('en-US')} hand{hands.length === 1 ? '' : 's'}</span>
            {hands.length > 0 && <span className="range">#{minNum}–#{maxNum}</span>}
          </div>

          <div className="upload-label">
            <span>{choosing ? 'Replays to add' : 'Hands to save'}</span>
            <span className={'count' + (atCap ? ' at-cap' : '')}>{selected.length.toLocaleString('en-US')} / {maxHands.toLocaleString('en-US')}</span>
          </div>

          <div className={'upload-entry' + (atCap ? ' is-full' : '')} onClick={() => numInputRef.current?.focus()}>
            {selected.length > PAGE ? <span className="upload-chip">{selected.length.toLocaleString()} selected</span> : selected.map((h) => (
              <span className="upload-chip" key={h.id}>
                #{h.number}
                <button className="chip-x" onClick={(e) => { e.stopPropagation(); removeChip(h); }} aria-label={`Remove hand ${h.number}`}>×</button>
              </span>
            ))}
            <input
              ref={numInputRef}
              className="upload-chip-input"
              type="text"
              aria-label="Hand numbers or ranges"
              value={inputValue}
              disabled={atCap || !hands.length}
              placeholder={
                selected.length === 0
                  ? 'Type a hand number or range, e.g. 12, 40-60'
                  : atCap ? `Maximum ${maxHands} reached` : 'Add another…'
              }
              onChange={(e) => setInputValue(e.target.value.replace(/[^0-9,\- ]/g, ''))}
              onKeyDown={onInputKeyDown}
              onBlur={event => {
                if (inputValue.trim() && !event.relatedTarget?.closest?.('.upload-preview-trigger')) processInput(inputValue);
              }}
            />
          </div>

          {entryError ? (
            <div className="upload-error" role="alert">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><path d="M12 16.5v.01" />
              </svg>
              <span>{entryError}</span>
            </div>
          ) : (
            <div className="upload-hint">
              Press Enter or comma to add. A range like 40-60 adds every hand in it.
            </div>
          )}

          <div className="upload-label" style={{ marginTop: 2 }}>
            <span>{isAll ? 'All hands in this log' : `All of ${heroLabel}'s hands`}</span>
            <span className="upload-bulk">
              {skipped > 0 && (
                <span className="upload-skipped">{skipped} hand{skipped === 1 ? '' : 's'} couldn’t be read</span>
              )}
              {marked.length > 0 && <button className="reset-link" onClick={() => selectMany(marked)}>Select flagged</button>}
              <button className="reset-link" disabled={!hands.length || !maxHands} onClick={() => selectMany(hands)}>
                {maxHands && hands.length > maxHands ? 'Select latest ' + maxHands.toLocaleString('en-US') : 'Select all'}
              </button>
              {selected.length > 0 && <button className="reset-link" onClick={clearSelected}>Clear</button>}
            </span>
          </div>
          <div className="upload-hands">
            <div className="upload-hands-scroll" ref={scroll}>
              {!hands.length && <div className="drawer-empty" role="status">All these hands are already in your library.</div>}
              {hands.slice(page * PAGE, (page + 1) * PAGE).map((h, index) => (
                <HandRow
                  key={h.id}
                  hand={h}
                  selected={picked.has(h)}
                  disabled={atCap && !picked.has(h)}
                  onPreview={() => setPreview(page * PAGE + index)}
                  onToggle={() => toggleHand(h)}
                />
              ))}
            </div>
          </div>

          {hands.length > PAGE && <div className="rv-paging">
            <button className="link-btn" disabled={!page} onClick={() => goTo(page - 1)}>Previous</button>
            <span>{page * PAGE + 1}–{Math.min(hands.length, (page + 1) * PAGE)} of {hands.length}</span>
            <button className="link-btn" disabled={(page + 1) * PAGE >= hands.length} onClick={() => goTo(page + 1)}>Next</button>
          </div>}
        </div>
        <div className="upload-foot">
          <span className="upload-foot-info"><b>{selected.length.toLocaleString()}</b> selected</span>
          <div className="upload-foot-actions">
            <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" disabled={!selected.length || selected.length > maxHands} onClick={() => onConfirm(selected)}>
              {choosing ? `Add ${selected.length} replay${selected.length === 1 ? '' : 's'}` : selected.length
                ? `Save ${selected.length} hand${selected.length === 1 ? '' : 's'}`
                : 'Save hands'}
            </button>
          </div>
        </div>
      </PickerDialog>
      {preview !== null && hands[preview] && <HandPreview hands={hands} index={preview} setIndex={setPreview} selected={picked.has(hands[preview])}
        atCap={atCap} onToggle={toggleHand} onClose={() => setPreview(null)}/>}
    </Backdrop>
  );
}

function DropZone({ isDragging, hasError, fileInputRef, setIsDragging }) {
  return (
    <div
      className={'upload-dropzone' + (isDragging ? ' is-dragging' : '') + (hasError ? ' has-error' : '')}
      onClick={() => fileInputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
    >
      <div className="upload-drop-icon">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 16V4" /><path d="M7 9l5-5 5 5" />
          <path d="M5 16v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2" />
        </svg>
      </div>
      <div className="upload-drop-title">
        {isDragging ? 'Drop to review' : <>Drag a log here or <span className="accent">browse</span></>}
      </div>
      <div className="upload-drop-sub">
        <span className="mono">.json</span>, <span className="mono">.csv</span> or <span className="mono">.txt</span>
      </div>
    </div>
  );
}

function PlayerRow({ player, isYou, onPick, duplicate }) {
  return (
    <button className="upload-player-row" onClick={onPick}>
      <span className="upload-player-name">
        {player.name}{player.nick && ' · ' + player.nick}{duplicate && ' · …' + String(player.id).slice(-5)}
        {isYou && <span className="upload-player-you">you</span>}
      </span>
      <span className="upload-player-count">{player.count} hand{player.count === 1 ? '' : 's'}</span>
      <span className="upload-player-go" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </span>
    </button>
  );
}

function HandRow({ hand, selected, disabled, onToggle, onPreview }) {
  const { summary } = hand;
  const players = summary.players || [];
  const shown = players.slice(0, 3).join(', ');
  const extra = players.length > 3 ? ` +${players.length - 3}` : '';
  return (
    <div className="upload-hand-wrap">
      <button
        className={'upload-hand-row' + (selected ? ' selected' : '')}
        aria-pressed={selected}
        aria-disabled={disabled}
        onClick={onToggle}
        style={disabled ? { opacity: 0.45 } : null}
      >
        <span className="upload-hand-num">#{hand.number}</span>
        <span className="upload-hand-meta">
          <span className="upload-hand-players">
            <span className="stakes">{summary.stakes}</span> · {players.length} players · {shown}{extra}
          </span>
          <span className="upload-hand-board">
            {!!summary.heroCards?.length && <span className="upload-hand-hero">
              You <PreviewCards label="Your hand" cards={summary.heroCards}/>
            </span>}
            {summary.board?.length
              ? <PreviewCards label="Board" cards={summary.board}/>
              : <span className="preflop">Pre-flop</span>}
          </span>
        </span>
        <span className="upload-hand-check">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6L9 17l-5-5" />
          </svg>
        </span>
      </button>
      <button type="button" className="upload-preview-trigger" aria-label={`Preview hand #${hand.number}`} aria-haspopup="dialog"
        title="Preview hand" onPointerDown={event => event.preventDefault()}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          onPreview();
        }}>
        <Eye size={17} strokeWidth={1.7}/>
      </button>
    </div>
  );
}

export { UploadModal, SaveHandsDialog };
