import { Dropdown } from './Dropdown.jsx';
import { handFormat } from './handFormat.js';
import { periodBounds, inPeriod } from './historyDates.js';
import './people.css';

export function filterHistory(rows, filters) {
  if (!rows) return rows;
  const bounds = periodBounds(filters);
  const format = filters?.format;
  if (!bounds && !format) return rows;
  return rows.filter(row => {
    if (!inPeriod(row, bounds)) return false;
    if (!format) return true;
    const n = row.stats?.players;
    const f = row.format || row.stats?.format || (row.replay ? handFormat(row.replay)
      : n === 2 ? 'heads-up' : n > 6 ? 'full-ring' : n > 2 ? 'short-handed' : null);
    return f === format;
  });
}

export function HistoryFilters({ value = {}, change, dates = true, format = true }) {
  const field = name => ({ value: value[name] || '', onChange: e => change({ ...value, [name]: e.target.value }) });
  return <div className="pl-filters">
    {dates && <label>Played<Dropdown aria-label="Playing dates" {...field('period')}>
      <option value="">All dates</option>
      {[7,30,90].map(n => <option key={n} value={String(n)}>Last {n} days</option>)}
      <option value="custom">Custom dates</option>
    </Dropdown></label>}
    {dates && value.period === 'custom' && <>
      <label>From<input type="date" {...field('from')} max={value.to}/></label>
      <label>Through<input type="date" {...field('to')} min={value.from}/></label>
      {value.from && value.to && value.to < value.from && <small role="alert">Choose an end date after the start date.</small>}
    </>}
    {format && <label>Format<Dropdown aria-label="Table format" {...field('format')}>
      <option value="">All tables</option><option value="heads-up">Heads-up</option>
      <option value="short-handed">3–6 players</option><option value="full-ring">7+ players</option>
    </Dropdown></label>}
    {value.period && <small>UTC · Undated hands excluded</small>}
    {(value.period || value.format) && <button className="link-btn" onClick={() => change({})}>Clear filters</button>}
  </div>;
}
