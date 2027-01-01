import React, { useMemo, useRef, useState } from 'react';
import { splitShareUrl } from './shareLinks.js';
import { decodeReplay, encodeReplay } from './replayShare.js';
import { decodeScenario, encodeScenario } from './scenario.js';
import { PlayingCard } from './Cards.jsx';
import { PickerDialog } from './Pickers.jsx';
import { Backdrop } from './Backdrop.jsx';
import { useFlash } from './hooks.js';

// Derive the preview and anonymous payload from the actual link. The original
// hand, local seat names and saved history stay untouched.
function previewOf(url) {
  const parts = splitShareUrl(url);
  if (!parts) return null;
  const replay = parts.kind === 'replay';
  const data = replay ? decodeReplay(parts.payload) : decodeScenario(parts.payload);
  if (!data) return null;
  const seats = replay ? data.setup.seats : data.players.filter(Boolean);
  const hasNames = replay ? seats.some(s => s.name) : data.playerNames.some(Boolean);
  const known = seats.filter(s => (replay ? s.cards : s.hand)?.length === 2).length;
  const encode = replay ? encodeReplay : encodeScenario;
  const anonymous = hasNames ? url.slice(0, url.indexOf('#') + 3) + encode(data, { hideNames: true }) : url;
  return { replay, hasNames, known, anonymous, count: seats.length, boards: [data.board, data.board2, data.board3].filter(b => b?.length) };
}

async function copyText(text, inputEl) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
  } else {
    inputEl?.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  }
}

/**
 * ShareModal — copy-to-clipboard link with hash-encoded scenario.
 * Friends opening the link will get the exact same setup loaded.
 * `short` (optional): { pro, signedIn, create(kind, payload), onUpgrade } adds the Pro section.
 */
export function ShareModal({ open, onClose, url, short = null }) {
  if (!open) return null;
  // Closing or changing hands clears all selections and pending short links.
  return <ShareContent key={url} onClose={onClose} originalUrl={url} short={short} />;
}

function ShareContent({ onClose, originalUrl, short }) {
  const preview = useMemo(() => previewOf(originalUrl), [originalUrl]);
  const [hideNames, setHideNames] = useState(true);
  const url = hideNames ? preview?.anonymous : originalUrl;
  const [copied, flashCopied, setCopied] = useFlash(1800, false);
  const [shortUrl, setShortUrl] = useState('');
  const [shortBusy, setShortBusy] = useState(false);
  const [shortError, setShortError] = useState(null);
  const [copiedShort, flashCopiedShort, setCopiedShort] = useFlash(1800, false);
  const [copyError, setCopyError] = useState(false);
  const inputRef = useRef(null);
  const shortRef = useRef(null);

  function changePrivacy(e) {
    setHideNames(e.target.checked);
    setCopied(false);
    setShortUrl('');
    setShortError(null);
    setCopiedShort(false);
    setCopyError(false);
  }

  async function copyLink(value, input, flash) {
    setCopyError(false);
    try {
      await copyText(value, input.current);
      if (input.current?.value === value) flash(true);
    } catch {
      input.current?.select();
      setCopyError(true);
    }
  }

  async function createShort() {
    const parts = splitShareUrl(url);
    setShortBusy(true);
    setShortError(null);
    try {
      const res = await short.create(parts.kind, parts.payload);
      if (res && res.ok && res.url) setShortUrl(res.url);
      else setShortError((res && res.error) || 'Could not create the link.');
    } catch {
      setShortError('Could not create the link.');
    } finally {
      setShortBusy(false);
    }
  }

  // Nobody could open such a link, and the player names in it could not be hidden.
  if (!preview) return (
    <Backdrop onClose={onClose}>
      <PickerDialog className="share-modal" label="Share scenario" onClose={onClose}>
        <div className="share-head">
          <div>
            <div className="auth-title">This hand can’t be shared</div>
            <div className="auth-sub">A link can’t show it. Check that no card is used twice.</div>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
      </PickerDialog>
    </Backdrop>
  );

  return (
    <Backdrop onClose={onClose}>
      <PickerDialog className="share-modal share-preview-dialog" label="Share scenario" onClose={onClose}>
        <div className="share-head">
          <div>
            <div className="auth-title">{preview?.replay ? 'Share replay' : 'Share scenario'}</div>
            <div className="auth-sub">
              Anyone with this link can see {preview?.replay ? 'all actions and known hole cards' : 'the board, ranges, pot odds and known hole cards'}.
            </div>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="share-body">
          {preview && (
            <div className="share-preview">
              <div className="share-preview-summary">
                <div>
                  <strong>{preview.count} {preview.count === 1 ? 'player' : 'players'}</strong>
                  <div>{preview.known * 2} known hole cards</div>
                </div>
                <div>
                  {preview.boards.map((board, index) => (
                    <div className="share-preview-board" key={index}>
                      {board.map((card, i) => <PlayingCard key={i} card={card} size="xs" />)}
                    </div>
                  ))}
                </div>
              </div>
              {preview.hasNames && (
                <label className="share-privacy">
                  <input type="checkbox" checked={hideNames} onChange={changePrivacy} disabled={shortBusy} />
                  Hide player names in new links
                </label>
              )}
            </div>
          )}
          <div className="share-link-label">Link</div>
          <div className="share-link-row">
            <input
              ref={inputRef}
              className="share-link"
              aria-label="Share link"
              type="text"
              value={url}
              readOnly
              onClick={(e) => e.target.select()}
            />
            <button className="btn btn-primary share-copy-btn" onClick={() => copyLink(url, inputRef, flashCopied)}>
              {copied ? (
                <>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                  Copied
                </>
              ) : (
                <>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
                  </svg>
                  Copy link
                </>
              )}
            </button>
          </div>

          {short && (short.pro ? (
            <div className="share-short">
              <div className="share-link-label">Permanent short link</div>
              {shortUrl ? (
                <>
                  <div className="share-link-row">
                    <input
                      ref={shortRef}
                      className="share-link share-link-short"
                      aria-label="Short link"
                      type="text"
                      value={shortUrl}
                      readOnly
                      onClick={(e) => e.target.select()}
                    />
                    <button className="btn btn-primary share-copy-btn" onClick={() => copyLink(shortUrl, shortRef, flashCopiedShort)}>
                      {copiedShort ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="share-hint">Stays live until you delete it from Hand History → Links.</div>
                </>
              ) : (
                <>
                  <div className="share-link-row">
                    <div className="share-short-blurb">Save a shorter link to your library.</div>
                    <button className="btn share-copy-btn" onClick={createShort} disabled={shortBusy}>
                      {shortBusy ? 'Creating…' : 'Create'}
                    </button>
                  </div>
                  {shortError && <div className="share-error" role="alert">{shortError}</div>}
                </>
              )}
            </div>
          ) : (
            <div className="share-pro-tease">
              <span>Save and manage permanent short links with Pro.</span>
              <button className="link-btn" onClick={short.onUpgrade}>{short.signedIn ? 'Upgrade' : 'See Pro'}</button>
            </div>
          ))}
          {copyError && <div className="share-error" role="alert">Couldn’t access your clipboard. Copy the selected link manually.</div>}
        </div>
      </PickerDialog>
    </Backdrop>
  );
}
