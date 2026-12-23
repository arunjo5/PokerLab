import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Upload } from 'lucide-react';
import { AnalyticsNav } from './Site.jsx';
import { Bankroll } from './Bankroll.jsx';
import { LedgerError, LedgerTotals, SaveLedger } from './LedgerPanel.jsx';
import { ledgerWrite, useLedgers } from './ledgerData.js';
import './ledgerPanel.css';

function RemoveEntry({ record, close, removed }) {
  const dialog = useRef(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const el = dialog.current;
    el.showModal?.();
    return () => el.close?.();
  }, []);
  async function remove() {
    if (busy) return;
    setBusy(true);
    const result = await ledgerWrite('DELETE', { key: record.key, version: record.updatedAt });
    if (result.ok && result.deleted) removed();
    else {
      setError(result.error || 'Couldn’t confirm removal.');
      setBusy(false);
    }
  }
  return <dialog className="lp-dialog" ref={dialog} aria-labelledby="lp-remove-title"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <h2 id="lp-remove-title">Remove {record.label}?</h2>
    <p>This removes the ledger and its results from your bankroll. Your saved hands stay in the library.</p>
    {error && <p role="alert">{error}</p>}
    <div className="lp-actions">
      <button className="btn" onClick={close} disabled={busy}>Cancel</button>
      <button className="btn lp-remove" onClick={remove} disabled={busy}>{busy ? 'Removing…' : 'Remove ledger'}</button>
    </div>
  </dialog>;
}

export default function BankrollView({ header, pro, draft, clearDraft, navigate, onImport, onReview, temporary }) {
  const data = useLedgers('', true);
  const [remove, setRemove] = useState(null);
  const [notice, setNotice] = useState('');
  const paid = pro && data.pro;
  const available = useMemo(() => {
    const ids = new Set(data.sessions?.map(s => s.id));
    if (temporary?.session.id) ids.add(temporary.session.id);
    return data.records?.map(r => r.sessionId && !ids.has(r.sessionId) ? { ...r, sessionId: null } : r);
  }, [data.records, data.sessions, temporary?.session.id]);
  const refresh = (message = '') => {
    setRemove(null);
    setNotice(message);
    data.reload();
  };
  const importFile = () => { setNotice(''); onImport(); };
  return <div className="app stats-page">
    {header}
    <main className="stats lp-page">
      <AnalyticsNav view="bankroll" navigate={navigate}/>
      <div className="stats-head">
        <div>
          <h1 className="stats-title">Bankroll</h1>
          <div className="stats-sub">Track your results with PokerNow session ledgers.</div>
        </div>
        <div className="lp-actions">
          <button className="btn btn-ghost" onClick={importFile}><Upload size={15}/>Import ledger</button>
          <button className="icon-btn" onClick={() => refresh()} aria-label="Refresh bankroll"><RefreshCw size={16}/></button>
        </div>
      </div>
      {notice && !draft && <p className="lp-note" role="status">{notice}</p>}
      {draft && <section className="st-card lp-panel">
        <LedgerTotals ledger={draft} pro={paid}/>
        {data.records && <SaveLedger key={draft.key} ledger={draft} prior={data.records.find(r => r.key === draft.key)}
          pro={paid} sessions={data.sessions} cancel={() => { clearDraft(); setNotice(''); }}
          onSaved={() => { clearDraft(); refresh('Saved to bankroll.'); }} reload={data.reload}/>}
      </section>}
      {data.error ? <LedgerError {...data}/> : !available ? <p className="lp-note" role="status">Loading sessions…</p> :
        <>
          {!data.sessions && <p className="lp-note">Saved hand links are unavailable. <button className="link-btn" onClick={() => refresh()}>Retry</button></p>}
          {(!draft || available.length > 0) && <Bankroll records={available} pro={paid}
            onDelete={setRemove} onOpen={r => onReview(r.sessionId)}
            onImport={importFile} onUpgrade={() => navigate('plans')}/>}
        </>}
      {remove && <RemoveEntry record={remove} close={() => setRemove(null)} removed={() => refresh('Ledger removed.')}/>}
    </main>
  </div>;
}
