import { Dropdown } from './Dropdown.jsx';
import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { formatAmount } from './bankroll.js';
import { matchLedger } from './ledgerImport.js';
import './ledgerImport.css';

const currencies = ['$', '€', '£', '¥'];
const units = { '$': 'USD ($)', '€': 'EUR (€)', '£': 'GBP (£)', '¥': 'JPY (¥)', chips: 'Chips' };
const format = (n, unit) => formatAmount(n, unit, false) + (unit === 'chips' ? ' chips' : '');

export function LedgerImportPanel({ ledger, log, pivot, money, setMoney, remove, add, pick, reset }) {
  const match = useMemo(() => log ? matchLedger(log, ledger) : null, [log, ledger]);
  const { currency, major } = money;
  // PokerNow marks whole chips but names no currency. '$' is only the fallback.
  const fromLog = match?.unit !== '$' && match?.unit;
  const options = log || ledger.decimal ? currencies : [...currencies, 'chips'];
  const unit = fromLog || (options.includes(currency) ? currency : '$');
  const scale = major && !ledger.decimal && unit !== 'chips' ? 100 : 1;
  const players = match?.matches || ledger.players;
  const error = match?.error || (ledger.decimal && unit === 'chips' && 'Chip logs require a ledger with whole chips.');
  const idsOnly = players.some(p => p.verified === false);
  const duplicates = new Set(), names = new Set();
  for (const p of players) {
    if (names.has(p.name)) duplicates.add(p.name);
    names.add(p.name);
  }
  return <>
    <div className="li-files">
      {log && <div><span>Log</span><b>{log.fileName}</b><button className="link-btn" onClick={() => remove('log')} aria-label="Remove hand log">Remove</button></div>}
      <div><span>Ledger</span><b>{ledger.fileName}</b>
        <button className="link-btn" onClick={log ? () => remove('ledger') : reset}>
          {log ? 'Use log only' : 'Different file'}
        </button>
      </div>
    </div>
    {!log && <button className="link-btn li-add" onClick={add}>Add PokerNow hand log</button>}
    {error ? <div className="upload-error" role="alert">{error} Remove one file to continue.</div> : <>
      <div className="li-settings">
        <label>Unit
          {fromLog ? <span>{units[unit]} · from log</span> :
            <Dropdown aria-label="Unit" value={unit} onChange={e => setMoney({ ...money, currency: e.target.value })}>
              {options.map(u => <option key={u} value={u}>{units[u]}</option>)}
            </Dropdown>}
        </label>
        {unit !== 'chips' && <label>Ledger amounts
          {ledger.decimal ? <span>Decimal currency</span> :
            <Dropdown aria-label="Ledger amounts" value={major ? 'major' : 'minor'} onChange={e => setMoney({ ...money, major: e.target.value === 'major' })}>
              <option value="minor">100 = {unit}1</option><option value="major">100 = {unit}100</option>
            </Dropdown>}
        </label>}
      </div>
      <p className="li-hint">
        {log ? idsOnly ? 'Only player IDs match. Check that these files cover the same session before selecting your player.' :
          'Matched by player ID and session. Choose your player to review the hands and ledger together.' :
          'Check the amounts and choose your player to preview the result. Upload a hand log for decision analysis.'}
      </p>
      <div className="upload-hands">
        <div className="upload-hands-scroll">
          {players.map(p => <button key={p.id} className="upload-player-row li-player" onClick={() => pick(p.logId ?? p.id, { player: p, unit, scale })}>
            <span>
              <strong>{p.name}</strong>
              {p.nick && <small> · {p.nick}</small>}
              {duplicates.has(p.name) && <small> …{p.id.slice(-5)}</small>}
              {pivot != null && (p.logId === pivot || p.ids?.includes(String(pivot))) && <span className="upload-player-you">you</span>}
              <small>Buy-in {format(p.buyIn * scale, unit)}{p.count && ' · ' + p.count + (p.count === 1 ? ' hand' : ' hands')}</small>
            </span>
            <b>Net {format(p.net * scale, unit)}</b>
            <ChevronRight size={15} aria-hidden="true"/>
          </button>)}
        </div>
      </div>
    </>}
  </>;
}
