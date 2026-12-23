import React, { useState, useEffect, useRef, useMemo } from 'react';
import { CardChip } from './Cards.jsx';
import { isHoldemDeal, parsePokerNowLog } from './pokernowImport.js';
import { parsePokerNowCsv, isPokerNowCsv } from './pokernowCsv.js';
import { parseHandHistory, isHandHistoryText } from './handHistory.js';
import { screenFile } from './sessionScreen.js';
import { isLedger, parseLedger, ledgerSummary } from './ledgerImport.js';
import { LedgerImportPanel } from './LedgerImportPanel.jsx';

const MAX_BYTES = 10 * 1024 * 1024;
const ALL_PLAYERS = '__all__';
const PAGE = 60;

const logError = "This doesn't look like a hand history. Export the hand log from PokerNow, PokerStars or GGPoker and try again.";

function parseUpload(text, file) {
  const fileName = file.name || 'log';
  if (isLedger(text)) return { ledger: { ...parseLedger(text), fileName } };
  try {
    // Detect content first. PokerNow's action log and its ledger are both CSV.
    const other = isHandHistoryText(text);
    const csv = !text.startsWith('{') && (isPokerNowCsv(text) || /\.(csv|txt)$/i.test(fileName) || file.type === 'text/csv');
    const parsed = other ? parseHandHistory(text) : csv ? parsePokerNowCsv(text) : parsePokerNowLog(text);
    if (!Array.isArray(parsed?.rawHands)) throw new Error('NOT_POKERNOW');
    return { log: { ...parsed, fileName, other } };
  } catch (e) {
    throw new Error(e.message === 'NOT_JSON' ? "We couldn't read that file — make sure it's an unedited export." : logError);
  }
}

function readFile(file, ref) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    ref.current = reader;
    reader.onload = () => resolve(String(reader.result).trimStart());
    reader.onerror = () => reject(new Error('Could not read that file. Try again.'));
    reader.onabort = () => reject(new Error('Cancelled'));
    reader.readAsText(file);
  });
}

// File intake never writes to history. Only the separate save picker has a cap.
function UploadModal({ open, onClose, onScreen, replacing }) {
  const [isDragging, setIsDragging] = useState(false);
  const [ledger, setLedger] = useState(null);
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
    return () => {
      readerRef.current?.abort();
      readerRef.current = null;
      request.current?.abort();
    };
  }, [open]);

  const fileName = parsed?.fileName || ledger?.fileName;
  const players = parsed?.players || [];
  const totalHands = useMemo(() => parsed?.rawHands.filter(isHoldemDeal).length || 0, [parsed]);
  const phase = reading ? 'reading' : heroId != null ? 'screening' : ledger ? 'ledger' :
    !parsed ? 'drop' : !players.length ? 'empty' : 'player';

  async function handleFiles(list) {
    const files = Array.from(list || []);
    if (!files.length || reading || heroId != null) return;
    if (files.length + Number(!!parsed) + Number(!!ledger) > 2) {
      setFileError('Choose one hand history and one PokerNow ledger.');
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
        setFileError('That file is unexpectedly large. Choose a file up to 10 MB.');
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
        if ((log && result.log) || (sheet && result.ledger)) throw new Error('Choose one hand history and one PokerNow ledger.');
        log ||= result.log;
        sheet ||= result.ledger;
      }
      if (log?.other && sheet) throw new Error('A PokerNow ledger can only be paired with a PokerNow log.');
      setParsed(log);
      setLedger(sheet);
    } catch (e) {
      if (readerRef.current) setFileError(e.message);
    } finally {
      if (readerRef.current) setReading(false);
      readerRef.current = null;
    }
  }

  function onDrop(e) {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer?.files);
  }

  async function pickPlayer(id, selection) {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    const { signal } = controller;
    setFileError(null);
    setHeroId(id);
    setProgress({ done: 0, total: totalHands });
    try {
      const summary = selection && await ledgerSummary(ledger, selection.player, selection.unit, selection.scale);
      if (signal.aborted) return;
      if (!parsed) {
        onScreen({ fileName, ledger: summary, ledgerOnly: true });
        return;
      }
      const scan = await screenFile(parsed, id, {
        signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      if (signal.aborted) return;
      if (!scan.rows.length || (summary && !scan.report?.hands.length)) {
        setHeroId(null);
        setFileError(summary ? 'No playable hands for this player. Remove the hand log to open just the ledger.' :
          'No usable hands for this selection. Choose a different player or file.');
        return;
      }
      const isAll = id === ALL_PLAYERS;
      const heroLabel = isAll ? 'All players' : players.find(p => p.id === id)?.name;
      onScreen({ ...scan, fileName, isAll, heroLabel, ...(summary && { ledger: summary }) });
    } catch (err) {
      if (signal.aborted) return;
      setHeroId(null);
      setFileError(selection && err.message?.startsWith('The ledger') ? err.message : 'Could not screen this session. Please try again.');
    }
  }

  function reset() {
    setParsed(null);
    setHeroId(null);
    setLedger(null);
    setReading(false);
    setFileError(null);
  }

  if (!open) return null;

  return (
    <div className="picker-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="share-modal upload-modal" role="dialog" aria-label="Import hand history" aria-modal="true">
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

        <div className="share-body" onDrop={phase === 'drop' ? undefined : onDrop}
          onDragOver={e => e.preventDefault()}>
          <input type="file" multiple hidden ref={fileInputRef}
            accept=".json,.csv,.txt,application/json,text/csv,text/plain"
            onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}/>
          {phase === 'reading' && <p role="status">Reading files…</p>}
          {phase === 'ledger' && <LedgerImportPanel ledger={ledger} log={parsed} pick={pickPlayer}
            add={() => fileInputRef.current?.click()} reset={reset}
            remove={what => { setFileError(null); if (what === 'ledger') setLedger(null); else setParsed(null); }}/>}
          {phase === 'drop' && (
            <DropZone
              isDragging={isDragging}
              hasError={!!fileError}
              fileInputRef={fileInputRef}
              setIsDragging={setIsDragging}
              onDrop={onDrop}
            />
          )}

          {fileError && (
            <div className="upload-error">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" /><path d="M12 8v5" /><path d="M12 16.5v.01" />
              </svg>
              <span>{fileError}</span>
            </div>
          )}

          {phase === 'drop' && <p className="li-hint">You can also drop a PokerNow ledger CSV on its own or alongside your hand log. Up to 10 MB per file.</p>}

          {phase === 'empty' && (
            <>
              <div className="upload-empty">
                <div className="upload-empty-icon">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 4h16v4H4z" /><path d="M4 10h16v10H4z" /><path d="M9 14h6" />
                  </svg>
                </div>
                <div className="upload-empty-title">No hands found in this file</div>
                <div className="upload-empty-sub">
                  We read the file fine, but it didn't contain any complete hands.
                  Make sure you exported the full hand log.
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
                      All hands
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
                <span>Or pick a player</span>
                <span className="count">just their hands</span>
              </div>
              <div className="upload-hands">
                <div className="upload-hands-scroll">
                  {players.map((p) => (
                    <PlayerRow
                      key={p.id}
                      player={p}
                      isYou={p.id === parsed.exportHeroId}
                      onPick={() => pickPlayer(p.id)}
                    />
                  ))}
                </div>
              </div>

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
      </div>
    </div>
  );
}

function SaveHandsDialog({ scan, maxHands, onClose, onConfirm, stored, flags }) {
  const { heroLabel, skipped, isAll, rows } = scan;
  const hands = useMemo(() => rows.filter(h => !stored?.has(h.id)), [rows, stored]);
  const [selected, setSelected] = useState([]);
  const [entryError, setEntryError] = useState(null);
  const [inputValue, setInputValue] = useState('');
  const [page, setPage] = useState(0);
  const numInputRef = useRef(null);
  const scroll = useRef(null);
  const minNum = hands.reduce((n, h) => Math.min(n, h.number), Infinity);
  const maxNum = hands.reduce((n, h) => Math.max(n, h.number), -Infinity);
  const atCap = selected.length >= maxHands;
  const picked = new Set(selected);
  const marked = hands.filter(h => Object.values(flags?.get(h.id) || {}).some(Boolean));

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
      setEntryError(`You can add up to ${maxHands} hands.`);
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
      setEntryError(`You can add up to ${maxHands} hands.`);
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
    <div className="picker-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="share-modal upload-modal save-hands" role="dialog" aria-label="Save hands" aria-modal="true">
        <div className="share-head">
          <div>
            <div className="auth-title">Save to library</div>
            <div className="auth-sub">Room for {maxHands.toLocaleString()} more {maxHands === 1 ? 'hand' : 'hands'}. Existing hands won’t be replaced.</div>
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
            <span><b>{heroLabel}</b> · {hands.length} hand{hands.length === 1 ? '' : 's'}</span>
            {hands.length > 0 && <span className="range">#{minNum}–#{maxNum}</span>}
          </div>

          <div className="upload-label">
            <span>Hands to save</span>
            <span className={'count' + (atCap ? ' at-cap' : '')}>{selected.length} / {maxHands}</span>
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
              disabled={atCap}
              placeholder={
                selected.length === 0
                  ? 'Type a hand number or range, e.g. 12, 40-60'
                  : atCap ? `Maximum ${maxHands} reached` : 'Add another…'
              }
              onChange={(e) => setInputValue(e.target.value.replace(/[^0-9,\- ]/g, ''))}
              onKeyDown={onInputKeyDown}
              onBlur={() => inputValue.trim() && processInput(inputValue)}
            />
          </div>

          {entryError ? (
            <div className="upload-error">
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
              <button className="reset-link" onClick={() => selectMany(hands)}>
                {hands.length > maxHands ? 'Select latest ' + maxHands : 'Select all'}
              </button>
              {selected.length > 0 && <button className="reset-link" onClick={clearSelected}>Clear</button>}
            </span>
          </div>
          <div className="upload-hands">
            <div className="upload-hands-scroll" ref={scroll}>
              {hands.slice(page * PAGE, (page + 1) * PAGE).map((h) => (
                <HandRow
                  key={h.id}
                  hand={h}
                  selected={picked.has(h)}
                  disabled={atCap && !picked.has(h)}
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
              {selected.length
                ? `Save ${selected.length} hand${selected.length === 1 ? '' : 's'}`
                : 'Save hands'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DropZone({ isDragging, hasError, fileInputRef, setIsDragging, onDrop }) {
  return (
    <div
      className={'upload-dropzone' + (isDragging ? ' is-dragging' : '') + (hasError ? ' has-error' : '')}
      onClick={() => fileInputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
      onDrop={onDrop}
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

function PlayerRow({ player, isYou, onPick }) {
  return (
    <button className="upload-player-row" onClick={onPick}>
      <span className="upload-player-name">
        {player.name}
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

function HandRow({ hand, selected, disabled, onToggle }) {
  const { summary } = hand;
  const players = summary.players || [];
  const shown = players.slice(0, 3).join(', ');
  const extra = players.length > 3 ? ` +${players.length - 3}` : '';
  return (
    <button
      className={'upload-hand-row' + (selected ? ' selected' : '')}
      aria-pressed={selected}
      onClick={onToggle}
      style={disabled ? { opacity: 0.45 } : null}
    >
      <span className="upload-hand-num">#{hand.number}</span>
      <span className="upload-hand-meta">
        <span className="upload-hand-players">
          <span className="stakes">{summary.stakes}</span> · {players.length} players · {shown}{extra}
        </span>
        <span className="upload-hand-board">
          {summary.board && summary.board.length
            ? summary.board.map((c, i) => <CardChip key={i} card={c} />)
            : <span className="preflop">Pre-flop</span>}
        </span>
      </span>
      <span className="upload-hand-check">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 6L9 17l-5-5" />
        </svg>
      </span>
    </button>
  );
}

export { UploadModal, SaveHandsDialog };
