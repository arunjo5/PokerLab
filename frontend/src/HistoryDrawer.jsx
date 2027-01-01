import { ConfirmDialog } from './ConfirmDialog.jsx';
import React, { useRef, useEffect, useState, useId } from 'react';
import { SuitGlyph, SUIT_RED, cardName } from './Cards.jsx';
import { HistoryFilters, filterHistory } from './HistoryFilters.jsx';
import { playedDay } from './historyDates.js';
import { useFlash, useReturnFocus } from './hooks.js';
import { PickerDialog } from './Pickers.jsx';

function relTime(d) {
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
  return d.toLocaleDateString();
}

function stageLabel(boardLen) {
  if (boardLen === 0) return 'Pre-flop';
  if (boardLen === 3) return 'Flop';
  if (boardLen === 4) return 'Turn';
  if (boardLen === 5) return 'River';
  return `${boardLen} board`;
}

function HistCard({ card }) {
  const red = SUIT_RED[card.s];
  return (
    <span className={'hist-card ' + (red ? 'red' : 'ink')} role="img" aria-label={cardName(card)}>
      <span className="hist-card-rank">{card.v === 'T' ? '10' : card.v}</span>
      <SuitGlyph suit={card.s} size={10} color="currentColor" />
    </span>
  );
}

function HistoryRow({ item, onLoad, onToggleFavorite, onDelete }) {
  const heroCards = item.heroCards;
  const heroIsRange = !heroCards && item.heroLabel;
  const board = item.boardPreview || [];
  const isReplay = !!item.isReplay;
  const id = useId();
  return (
    <div className={'hist-row ' + (item.starred ? 'starred ' : '') + (isReplay ? 'is-replay' : '')}>
      <button id={id} className="hist-load" onClick={onLoad}>
        <div className="hist-row-top">
          <div className="hist-row-stage">
            {isReplay && <span className="hist-replay-badge"><svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3" /></svg>REPLAY</span>}
            {isReplay ? item.name || 'Full hand' : stageLabel(item.boardLen)}
            <span className="hist-row-sep">·</span>
            <span className="hist-row-players">{item.playerCount}-way</span>
            {isReplay && item.blindsLabel && (
              <><span className="hist-row-sep">·</span><span className="hist-row-players">{item.blindsLabel}</span></>
            )}
            {!isReplay && item.name && (
              <>
                <span className="hist-row-sep">·</span>
                <span className="hist-row-name">{item.name}</span>
              </>
            )}
          </div>
          <span className="hist-time" title={item.importedAt ? 'Added ' + new Date(item.importedAt).toLocaleString() : undefined}>
            {isReplay && (item.playedAt ? 'Played ' : 'Added ')}{item.playedAt ? playedDay(item.playedAt) : relTime(new Date(item.ts))}
          </span>
        </div>
        <div className="hist-row-cards">
          {heroCards && heroCards.length > 0 && (
            <span className="hist-card-group">
              <span className="hist-row-tag">HERO</span>
              {heroCards.map((c, i) => <HistCard key={i} card={c} />)}
            </span>
          )}
          {heroIsRange && (
            <span className="hist-card-group">
              <span className="hist-row-tag">HERO</span>
              <span className="hist-card range-tag">{item.heroLabel}</span>
            </span>
          )}
          {board.length > 0 && (
            <span className="hist-card-group">
              <span className="hist-row-tag">BOARD</span>
              {board.map((c, i) => <HistCard key={i} card={c} />)}
            </span>
          )}
        </div>
        <div className="hist-row-meta">
          {item.heroEquity != null
            ? <><span className="hist-equity-pill">{item.heroEquity.toFixed(1)}%</span> hero equity</>
            : isReplay ? 'Stored hand' : '—'}
          {isReplay && item.actionCount != null && (
            <span className="hist-row-meta-sub"> · {item.actionCount} action{item.actionCount === 1 ? '' : 's'} · click to replay</span>
          )}
          {!isReplay && item.topName && item.topName !== item.heroName && item.topEquity != null && (
            <span className="hist-row-meta-sub"> · leader {item.topName} {item.topEquity.toFixed(1)}%</span>
          )}
        </div>
      </button>
      <div className="hist-actions">
        <button
          className={'hist-star ' + (item.starred ? 'on' : '')}
          onClick={onToggleFavorite}
          aria-label={item.starred ? 'Unfavorite' : 'Favorite'}
          aria-describedby={id}
          title={item.starred ? 'Unfavorite' : 'Favorite'}
        >
          <svg width="14" height="14" viewBox="0 0 24 24"
               fill={item.starred ? 'currentColor' : 'none'}
               stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
            <path d="M12 2.5l2.9 6.3 6.9.8-5.1 4.7 1.4 6.7L12 17.7l-6.1 3.3 1.4-6.7L2.2 9.6l6.9-.8z" />
          </svg>
        </button>
        <button className="hist-del" onClick={onDelete} aria-label="Delete" aria-describedby={id} title="Delete">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M4 7h16" />
            <path d="M9 7V4h6v3" />
            <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/**
 * HistoryDrawer — slide-in panel of saved hands. Filter All / Starred,
 * load, favorite, delete, clear all.
 */
// one short link row
function LinkRow({ link, url, onOpen, onDelete, onRename }) {
  const [copied, flashCopied] = useFlash(1500, false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(link.name || '');
  const doneRef = useRef(false);
  const [renameButton, returnFocus] = useReturnFocus(editing);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      flashCopied(true);
    } catch { /* clipboard blocked; the url is visible in the row */ }
  }

  function startRename() {
    setDraft(link.name || '');
    doneRef.current = false;
    setEditing(true);
  }

  // enter/blur save, escape cancels; the ref guards the blur after enter
  function finishRename(save) {
    if (doneRef.current) return;
    doneRef.current = true;
    setEditing(false);
    const name = draft.trim();
    if (save && name !== (link.name || '')) onRename(name);
  }

  return (
    <div className="link-row">
      <button className="link-load" onClick={onOpen} title="Open">
        <div className="link-row-top">
          <span className="link-kind">{link.kind === 'replay' ? 'REPLAY' : 'SPOT'}</span>
          <span className="link-row-name">{link.name || 'Untitled'}</span>
          <span className="hist-time">{relTime(new Date(link.createdAt))}</span>
        </div>
        <div className="link-row-url">{url.replace(/^https?:\/\//, '')}</div>
        <div className="link-row-meta">{link.views} view{link.views === 1 ? '' : 's'}</div>
      </button>
      <div className="link-acts">
        {editing ? (
          <input
            className="link-rename"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); returnFocus(); finishRename(true); }
              else if (e.key === 'Escape') { e.preventDefault(); returnFocus(); finishRename(false); }
            }}
            onBlur={() => finishRename(true)}
            autoFocus
            maxLength={100}
            placeholder="Name"
            aria-label="Link name"
          />
        ) : (
          <>
            <button className="link-act" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            <button ref={renameButton} className="link-act" onClick={startRename}>Rename</button>
          </>
        )}
        <button className="hist-del" onClick={onDelete} aria-label="Delete link" title="Delete link">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M4 7h16" />
            <path d="M9 7V4h6v3" />
            <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
          </svg>
        </button>
      </div>
    </div>
  );
}

export function HistoryDrawer({
  open,
  inline = false,
  sessions,
  onImport,
  onClose,
  history,
  loading,
  error,
  onLoad,
  onToggleFavorite,
  onDelete,
  onClear,
  user,
  cap,
  saved,
  hasMore,
  loadingMore,
  onLoadMore,
  onRetry,
  starredLoading,
  starredFailed,
  onNeedStarred,
  links,
  linksLoading,
  linksError,
  onRetryLinks,
  linkUrl,
  onOpenLink,
  onDeleteLink,
  onRenameLink,
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [dates, setDates] = useState({});
  const showLinks = Array.isArray(links);
  // the tab can vanish mid-view (free user deleting their last link)
  useEffect(() => { if (!showLinks && filter === 'links') setFilter('all'); }, [showLinks, filter]);
  const [confirmation, setConfirmation] = useState(null);
  const showSessions = inline && sessions && filter === 'sessions';
  const showHands = !showSessions && filter !== 'links';
  useEffect(() => { if (!open) { setFilter('all'); setConfirmation(null); } }, [open]);

  const keyword = query.trim().toLowerCase();
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(60);
  const filtering = keyword || dates.period || dates.format;
  const searching = inline && open && filtering && showHands && hasMore && !error && !loading;
  useEffect(() => {
    if (!searching || loadingMore || paused) return;
    const timer = setTimeout(async () => {
      if (await onLoadMore(true) === false) setPaused(true);
    }, 180);
    return () => clearTimeout(timer);
  }, [searching, loadingMore, paused, onLoadMore, keyword]);
  useEffect(() => {
    setVisible(60);
    setPaused(false);
    setConfirmation(null);
  }, [keyword, filter, dates]);
  // Ask again when a refresh replaces the list while the tab is open.
  useEffect(() => {
    if (filter === 'starred' && hasMore) onNeedStarred?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, hasMore, history]);
  if (!open) return null;

  const failed = showHands && error ? { title: "Couldn't load history", detail: error, retry: onRetry }
    : filter === 'starred' && starredFailed ? { title: "Couldn't load your favorites", retry: onNeedStarred }
    : filter === 'links' && linksError && !linksLoading ? { title: "Couldn't load your links", detail: linksError, retry: onRetryLinks }
    : null;
  const total = hasMore || loading || error ? Math.max(saved || 0, history.length) : history.length;
  const unloaded = (error || loading) && !history.length;
  const count = total || !unloaded ? total.toLocaleString('en-US') : null; // unknown is not 0
  const remaining = Math.max(0, cap - total);
  const starredCount = history.filter(h => h.starred).length;
  // Only loaded rows can be counted.
  const starredKnown = !unloaded && !starredFailed && (!hasMore || (filter === 'starred' && !starredLoading));
  const list = !showHands ? [] : filterHistory(history, dates).filter(h => {
    if (filter === 'starred' && !h.starred) return false;
    if (!keyword) return true;
    const names = h.replay?.setup?.seats?.map(s => s?.name) || h.playerNames || [];
    const cards = [...(h.heroCards || []), ...(h.boardPreview || [])].map(c => c.v + c.s);
    return [h.name, h.heroName, h.topName, ...names, ...cards, cards.join(''), h.blindsLabel, h.isReplay ? 'replay' : stageLabel(h.boardLen)]
      .join(' ').toLowerCase().includes(keyword);
  });

  const Panel = inline ? 'aside' : PickerDialog;
  const panel = inline ? { className: 'history-library', role: 'region', 'aria-label': 'Hand history' } :
    { className: 'drawer', label: 'Hand history', onClose };

  return (
    <>
      {!inline && <div className="drawer-overlay" onClick={onClose} />}
      <Panel {...panel}>
        <div className="drawer-head">
          <div>
            {inline ? <h1>Hand library</h1> : <div className="drawer-title">Hand history</div>}
            <div className="drawer-sub">
              {inline ? count ? <>{count} of {cap?.toLocaleString('en-US')} hands saved</> : '\u00a0' : user
                ? <>Signed in as <span style={{ color: 'var(--text)' }}>{user.name || user.email}</span>{count && <> · {count} hand{total === 1 ? '' : 's'}</>}</>
                : 'Sign in to sync across devices'}
            </div>
            {user && !inline && (
              <div className="drawer-sub" style={{ marginTop: 2, fontSize: 11, opacity: 0.7 }}>
                Up to {(cap || 500).toLocaleString('en-US')} hands. Replays and favorites stay.
              </div>
            )}
          </div>
          {inline ? <button className="btn btn-primary" onClick={onImport}>Import hands</button> : <button className="modal-x" onClick={onClose} aria-label="Close">×</button>}
        </div>

        {inline && cap > 0 && total >= cap * .8 && (
          <div role="status" className={'library-cap' + (total >= cap * .95 ? ' near-full' : '')}>
            <strong>{remaining ? remaining.toLocaleString('en-US') + (remaining === 1 ? ' space left.' : ' spaces left.') : 'Library full.'}</strong>{' '}
            {sessions ? 'Archive replays in Sessions to free up space.' : 'Remove saved hands to free up space.'}
          </div>
        )}
        <div className="drawer-tabs">
          <button className={'drawer-tab ' + (filter === 'all' ? 'active' : '')} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            All{count && <span className="drawer-tab-count">{count}</span>}
          </button>
          {inline && sessions && <button className={'drawer-tab ' + (showSessions ? 'active' : '')}
            aria-pressed={showSessions} onClick={() => setFilter('sessions')}>Sessions</button>}
          <button className={'drawer-tab ' + (filter === 'starred' ? 'active' : '')} aria-pressed={filter === 'starred'} onClick={() => { setFilter('starred'); if (onNeedStarred) onNeedStarred(); }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" style={{ marginRight: 4 }}>
              <path d="M12 2.5l2.9 6.3 6.9.8-5.1 4.7 1.4 6.7L12 17.7l-6.1 3.3 1.4-6.7L2.2 9.6l6.9-.8z" />
            </svg>
            Starred{starredKnown && <span className="drawer-tab-count">{starredCount.toLocaleString('en-US')}</span>}
          </button>
          {showLinks && (
            <button className={'drawer-tab ' + (filter === 'links' ? 'active' : '')} aria-pressed={filter === 'links'} onClick={() => setFilter('links')}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 4 }}>
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
              </svg>
              Links{(links.length > 0 || !linksError) && <span className="drawer-tab-count">{links.length}</span>}
            </button>
          )}
          {history.length > 0 && filter === 'all' && !filtering && (
            <button className="drawer-tab-clear" onClick={() => setConfirmation({
              title: 'Clear all unfavorited hands?', action: 'Clear', phrase: 'CLEAR', run: onClear,
              description: 'This permanently removes every unstarred hand from your library, including hands on other pages. Starred hands stay in your library.',
            })}>Clear all</button>
          )}
        </div>

        {inline && showHands && (loading || total > 0 || filtering) && <HistoryFilters value={dates} change={setDates}/>}
        {inline && showHands && <input type="search" className="library-search share-link" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search by hand, player or card" aria-label="Search hand history"/>}
        {showSessions ? sessions : <div className="drawer-body">
          {failed && <div className="drawer-empty" role="alert">
            <div className="drawer-empty-title">{failed.title}</div>
            {failed.detail && <div className="drawer-empty-sub">{failed.detail}</div>}
            <button className="btn btn-ghost" onClick={() => failed.retry()}>Try again</button>
          </div>}
          {showLinks && filter === 'links' ? (
            linksLoading ? (
              <div className="drawer-empty">
                <div className="drawer-empty-sub">Loading links…</div>
              </div>
            ) : links.length === 0 ? !failed && (
              <div className="drawer-empty">
                <div className="drawer-empty-title">No short links yet</div>
                <div className="drawer-empty-sub">Open Share on a spot or replay and create a permanent link.</div>
              </div>
            ) : links.map(l => (
              <LinkRow
                key={l.code}
                link={l}
                url={linkUrl(l.code)}
                onOpen={() => onOpenLink(l.code)}
                onDelete={() => setConfirmation({
                  title: 'Delete shared link?', action: 'Delete link', run: () => onDeleteLink(l.code),
                  description: 'Anyone with the link to “' + (l.name || l.code) + '” will lose access. This cannot be undone.',
                })}
                onRename={(name) => onRenameLink(l.code, name)}
              />
            ))
          ) : loading ? (
            <div className="drawer-empty">
              <div className="drawer-empty-sub">Loading hand history…</div>
            </div>
          ) : filter === 'starred' && starredLoading && !list.length ? (
            <div className="drawer-empty">
              <div className="drawer-empty-sub">Loading favorites…</div>
            </div>
          ) : list.length === 0 && failed ? null
          : list.length === 0 && filtering ? (
            !hasMore && <div className="drawer-empty">No matching hands.</div>
          ) : list.length === 0 && (filter !== 'all' || !hasMore) ? (
            <div className="drawer-empty">
              <div className="drawer-empty-icon">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </div>
              <div className="drawer-empty-title">
                {filter === 'starred' ? 'No favorited hands yet' : 'No saved hands yet'}
              </div>
              <div className="drawer-empty-sub">
                {filter === 'starred'
                  ? 'Tap the star on any saved hand to keep it here.'
                  : 'Hit Favorite while analyzing to keep a hand for later.'}
              </div>
            </div>
          ) : (
            <>
              {(inline ? list.slice(0, visible) : list).map(h => (
                <HistoryRow
                  key={h.id}
                  item={h}
                  onLoad={() => onLoad(h)}
                  onToggleFavorite={() => onToggleFavorite(h.id, !h.starred)}
                  onDelete={() => setConfirmation({
                    title: h.starred ? 'Delete starred hand?' : 'Delete saved hand?', action: 'Delete hand',
                    run: () => onDelete(h.id),
                    description: (h.name ? '“' + h.name + '”' : 'This hand') + ' will be permanently removed from your library.',
                  })}
                />
              ))}
            </>
          )}
          {searching && (paused
            ? <button className="btn btn-ghost drawer-more" onClick={() => setPaused(false)}>Retry search</button>
            : <div role="status" className="library-progress">Searching all saved hands…</div>)}
          {showHands && !error && !loading && (
            inline && list.length > visible
              ? <button className="btn btn-ghost drawer-more" onClick={() => setVisible(n => n + 60)}>Show more</button>
              : filter === 'all' && hasMore && !filtering &&
                <button className="btn btn-ghost drawer-more" onClick={() => { setVisible(list.length + 60); onLoadMore(); }} disabled={loadingMore}>
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
          )}
        </div>}
        {confirmation && <ConfirmDialog {...confirmation} onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            setConfirmation(null);
            confirmation.run();
          }}>{confirmation.description}</ConfirmDialog>}
      </Panel>
    </>
  );
}
