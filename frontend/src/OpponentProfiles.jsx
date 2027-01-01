import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Info } from './Info.jsx';
import { Dropdown } from './Dropdown.jsx';
import { ReplayEngine } from './replayerEngine.js';
import { newestFirst, playedDay } from './historyDates.js';
import { sessionName } from './sessionStats.js';
import { matchingHand, opponentProfiles, profileDraft, profileTrends, readConfidence, readContext, scopeProfile, sizeLabels, studyIdea } from './opponentProfiles.js';
import './opponentProfiles.css';

const count = n => n.toLocaleString('en-US');
const plural = (n, word) => count(n) + ' ' + word + (n === 1 ? '' : 's');
const rate = (hits, total) => total ? Math.round(100 * hits / total) + '%' : '—';
const street = index => ReplayEngine.STREET_NAMES[index];

function PageControls({ page, pages, go }) {
  if (pages < 2) return null;
  return <div className="op-pages">
    <button type="button" aria-label="Previous page" className="btn btn-ghost" disabled={!page} onClick={() => go(page - 1)}><ChevronLeft size={15}/></button>
    <span aria-live="polite">{page + 1} / {pages}</span>
    <button type="button" aria-label="Next page" className="btn btn-ghost" disabled={page + 1 >= pages} onClick={() => go(page + 1)}><ChevronRight size={15}/></button>
  </div>;
}

function PlayerPicker({ players, current, select }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const picker = useRef(null);
  const input = useRef(null);
  const matches = players.filter(p => [p.name, ...p.aliases].some(n => n.toLowerCase().includes(query.trim().toLowerCase())));
  const pages = Math.ceil(matches.length / 8);
  const page = Math.min(index, Math.max(0, pages - 1));
  function close() {
    picker.current.open = false;
    picker.current.querySelector('summary').focus();
    setQuery('');
    setIndex(0);
  }
  useEffect(() => {
    function dismiss(event) {
      if (picker.current?.open && !picker.current.contains(event.target)) picker.current.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, []);
  return <details className="op-picker" ref={picker}
    onKeyDown={e => { if (e.key === 'Escape') close(); }}
    onToggle={e => { if (e.currentTarget.open) input.current?.focus(); }}>
    <summary className="btn btn-ghost">Change opponent <ChevronDown size={15}/></summary>
    <div className="op-picker-panel">
      <label><Search size={15}/><input ref={input} type="search" aria-label="Search opponents"
        value={query} placeholder="Search by name" onChange={e => { setQuery(e.target.value); setIndex(0); }}/></label>
      {!matches.length && <p role="status">No matching opponents.</p>}
      {matches.slice(8 * page, 8 * (page + 1)).map(p =>
        <button key={p.key} type="button" className="op-option" aria-pressed={current === p.key}
          onClick={() => { close(); select(p.key); }}>
          <strong>{p.name}{p.suffix}</strong>{' '}<span>{plural(p.hands, 'hand')}</span>
        </button>)}
      <PageControls page={page} pages={pages} go={setIndex}/>
    </div>
  </details>;
}

function Metric({ label, info, hits, total }) {
  return <div>
    <span>{label} <Info label={label} text={info}/></span>
    <strong>{rate(hits, total)}</strong>
    <small>{total ? `${count(hits)} of ${count(total)}` : 'No opportunities'}</small>
  </div>;
}

function Evidence({ profile, filter, reset, target, onOpenHand }) {
  const [page, setPage] = useState(0);
  const hands = useMemo(() => profile.history.filter(hand => matchingHand(hand, filter.id)).sort(newestFirst), [profile, filter.id]);
  const pages = Math.ceil(hands.length / 5);
  const current = Math.min(page, Math.max(0, pages - 1));
  return <section className="op-block op-evidence" ref={target} tabIndex={-1} aria-label="Supporting hands">
    <div className="op-row">
      <h3>{filter.label} <small>{count(hands.length)}</small></h3>
      {filter.id !== 'all' && <button type="button" className="link-btn" onClick={reset}>Show all hands</button>}
    </div>
    {hands.slice(current * 5, (current + 1) * 5).map(hand => {
      const actions = hand.streets.flatMap((s, i) => {
        if (!s?.open && !s?.response) return [];
        const opener = s.fraction == null ? s.open : 'bet ' + Math.round(100 * s.fraction) + '%';
        return [street(i) + ' ' + [opener, s.response].filter(Boolean).join(' / ')];
      });
      return <button key={hand.id} type="button" disabled={hand.archived} className="op-hand" onClick={() => onOpenHand(hand.id)}>
        <span><strong>{hand.name}</strong><small>{hand.playedAt ? playedDay(hand.playedAt) : sessionName({ ...hand.session, at: hand.session?.playedAt })}</small></span>
        <span>{hand.position} · {hand.preflop}<small>{hand.players}-handed{hand.streets[3].players ? ' · ' + hand.streets[3].players + ' on river' : ''}</small></span>
        <span>{actions.join(' · ') || 'No postflop action'}</span>
        {!hand.archived && <ChevronRight size={16} aria-hidden="true"/>}
      </button>;
    })}
    <PageControls page={current} pages={pages} go={setPage}/>
  </section>;
}

const allHands = { id: 'all', label: 'Hands together' };

function Matchups({ profile }) {
  const { periods, versus } = profileTrends(profile);
  return <section className="op-block">
    <h3>Against you and other players</h3>
    <table aria-label="Responses by bettor">
      <thead><tr><th>Bettor</th><th>Faced</th><th>Fold</th><th>Call</th><th>Raise</th></tr></thead>
      <tbody>{versus.map(s => <tr key={s.target}><th>{s.target === 'you' ? 'You' : 'Others'}</th><td>{s.faced}</td>
        <td>{rate(s.folds,s.faced)}</td><td>{rate(s.calls,s.faced)}</td><td>{rate(s.raises,s.faced)}</td></tr>)}</tbody>
    </table>
    <p>First response to an opening bet on each postflop street. Raises faced later are excluded.</p>
    {periods.length > 0 && <table aria-label="Opponent trends">
      <thead><tr><th>By date played</th><th>Hands</th><th>VPIP</th><th>PFR</th></tr></thead>
      <tbody>{periods.map((p,i) => <tr key={i}><th>{i ? 'Recent half' : 'Earlier half'}
        <small>{p.first.slice(0,10)} – {playedDay(p.last)}</small></th><td>{p.hands}</td>
        <td>{rate(p.vpip,p.acted)}</td><td>{rate(p.pfr,p.acted)}</td></tr>)}</tbody>
    </table>}
  </section>;
}

function ScopedStudy({ profile, ...props }) {
  const [scope, change] = useState({});
  const current = useMemo(() => scopeProfile(profile, scope), [profile, scope]);
  const tables = [...profile.tables].sort(([a],[b]) => a - b);
  const dated = profile.history.filter(h => h.playedAt).length;
  const field = name => ({ value: scope[name] || '', onChange: e => change({ ...scope, [name]: e.target.value }) });
  const active = Object.values(scope).some(Boolean);
  return <>
    {props.pro && tables.length > 1 && <details className="op-block op-sizes">
      <summary>Compare starting table sizes <ChevronDown size={16}/></summary>
      <table aria-label="Starting table sizes">
        <thead><tr><th>Dealt in</th><th>Hands</th><th>VPIP</th><th>PFR</th><th>3-bet</th></tr></thead>
        <tbody>{tables.map(([n, p]) => <tr key={n}>
          <th scope="row"><button className="op-pick" aria-pressed={Number(scope.players) === n}
            onClick={() => change({ players:n })}>{n === 2 ? 'Heads-up' : n + '-handed'}<ChevronRight size={13}/></button></th>
          <td>{count(p.hands)}</td><td>{rate(p.vpip,p.acted)}</td><td>{rate(p.pfr,p.acted)}</td>
          <td>{rate(p.threeBet,p.chances)}<small>{p.threeBet} / {p.chances}</small></td>
        </tr>)}</tbody>
      </table>
      <p>Choose a row to study just that table size. A hand that started six-handed stays six-handed, even if only two players see the river.</p>
    </details>}
    {props.pro && <div className="op-scope">
      {tables.length > 1 && <label>Dealt in<Dropdown aria-label="Starting players" {...field('players')}>
        <option value="">All sizes</option>
        {tables.map(([n,p]) => <option key={n} value={n} data-count={count(p.hands)}>{n === 2 ? 'Heads-up' : n + '-handed'}</option>)}
      </Dropdown></label>}
      <label>Position<Dropdown aria-label="Opponent position" {...field('position')}>
        <option value="">All seats</option>
        {[...profile.positions].map(([pos,p]) => <option key={pos} value={pos} data-count={count(p.hands)}>{pos}</option>)}
      </Dropdown></label>
      {!!dated && <label>Sample<Dropdown aria-label="Opponent sample" {...field('recent')}>
        <option value="">All hands</option>
        {[25,50,100].map(n => <option key={n} value={n}>Last {n} dated</option>)}
      </Dropdown></label>}
      {active && <button className="link-btn" onClick={() => change({})}>Clear selection</button>}
      {active && <span role="status">{plural(current.hands, 'matching hand')}</span>}
    </div>}
    {current.hands ? <PlayerStudy key={JSON.stringify(scope)} profile={current} {...props}/> :
      <p role="status">Try another seat or table size.</p>}
  </>;
}

function PlayerStudy({ profile, onSolver, onOpenHand, pro }) {
  const initial = profile.history.some(h => !h.shared) ? { id:'all', label:'Observed hands' } : allHands;
  const [filter, setFilter] = useState(initial);
  const evidence = useRef(null);
  function viewHands(id, label, scoped = false) {
    setFilter({ id, label, scoped });
    requestAnimationFrame(() => {
      evidence.current?.focus({ preventScroll: true });
      evidence.current?.scrollIntoView?.({ block: 'start' });
    });
  }
  const [vsMe, setVsMe] = useState(false);
  const [pot, setPot] = useState('');
  const sample = useMemo(() => scopeProfile(profile, { pot }), [profile, pot]);
  const direct = pro ? profileDraft(sample, true) : null;
  const restricted = vsMe && !!direct;
  const draft = restricted ? direct : profileDraft(sample);
  const idea = studyIdea(sample, restricted && direct.exploit.source.obs);
  const bets = profile.sizes.reduce((a, b) => a + b, 0);
  const river = draft?.exploit.source.obs || sample.streets[3];
  const context = readContext(sample, restricted);
  // Resolve evidence against the current filter on every render. Two date
  // ranges can have identical counts but completely different decisions.
  const matched = filter.scoped && restricted ? { ...sample, history:sample.history.filter(h => h.streets[3].against === 'you') } : sample;
  return <>
    <div className="op-metrics">
      <Metric label="VPIP" info="Hands in which this player voluntarily put chips in preflop. Hands where everyone folds to their blind are left out." hits={profile.vpip} total={profile.acted}/>
      <Metric label="Preflop raise" info="Hands with at least one preflop raise. Hands where everyone folds to their blind are left out." hits={profile.pfr} total={profile.acted}/>
      <Metric label="3-bet" info="Reraises out of opportunities to raise against one preflop raise." hits={profile.threeBet} total={profile.chances}/>
      <Metric label="River fold" info="Folds on the first response to a river bet, using the selected river sample. Excludes responses to a raise by the initial bettor." hits={river.fold} total={river.faced}/>
    </div>
    <div className="op-focus">
      <div>
        <h3>What to study <small>{context}</small></h3>
        {pro && <div className="op-scope">
          <label>River pot<Dropdown aria-label="Players on river" value={pot}
            onChange={e => { setPot(e.target.value); setVsMe(false); setFilter(initial); }}>
            <option value="">All rivers</option><option value="heads-up">Heads-up</option><option value="multiway">Multiway</option>
          </Dropdown></label>
          <Info label="River sample" text="Counts players still in the pot at the start of the river. Older hands without a known river count appear only in All rivers. Confidence uses opportunities for each decision. Fewer than 12 is low, 12–49 moderate and 50 or more higher."/>
        </div>}
        <p>{pot && !sample.hands ? 'No matching river decisions. Try another pot size.' : idea.text}{' '}
          {idea.filter !== 'all' && <button type="button" className="link-btn" onClick={() => viewHands(idea.filter, 'Hands behind this read', true)}>Review hands</button>}</p>
        {pro && <div className="op-confidence">
          {!restricted && <span>{plural(river.betOpp, 'chance')} to bet · {readConfidence(river.betOpp)} confidence</span>}
          <span>{plural(river.faced, 'bet')} faced · {readConfidence(river.faced)} confidence</span>
        </div>}
      </div>
      {pro && <div>
        {direct && <label className="op-direct">
          <input type="checkbox" checked={vsMe} onChange={e => { setVsMe(e.target.checked); setFilter(initial); }}/>
          Only responses to my river bets ({direct.exploit.source.obs.faced})
        </label>}
        <button type="button" className="btn btn-primary" disabled={!draft} onClick={() => onSolver(draft)}>Open exploit solver <ArrowUpRight size={15}/></button>
        <small>{!draft ? 'Needs an observed river decision.' : draft.exploit.source.example
          ? `${draft.exploit.source.example} · editable example ranges`
          : 'Uses a sample board and ranges with this player’s river rates.'}</small>
        {pot === 'multiway' && <small>Solver models two players. Multiway rates are a comparison only.</small>}
      </div>}
    </div>
    {pro && <Matchups profile={profile}/>}
    <div className="op-grid">
      <section className="op-block">
        <h3>Preflop by position</h3>
        <table aria-label="Position breakdown">
          <thead><tr><th>Seat</th><th>Hands</th><th>VPIP</th><th>PFR</th><th>3-bet</th></tr></thead>
          <tbody>{[...profile.positions].map(([pos, p]) =>
            <tr key={pos}>
              <th scope="row"><button type="button" className="op-pick" onClick={() => viewHands('pos-' + pos, pos + ' hands')}>{pos}<ChevronRight size={13}/></button></th>
              <td>{count(p.hands)}</td><td>{rate(p.vpip, p.acted)}</td><td>{rate(p.pfr, p.acted)}</td>
              <td>{rate(p.threeBet, p.chances)}<small>{p.threeBet} / {p.chances}</small></td>
            </tr>)}</tbody>
        </table>
        <p>Select a seat to review hands from that position.</p>
      </section>
      <section className="op-block">
        <h3>First decisions by street</h3>
        <table aria-label="Postflop decisions">
          <thead><tr><th>Street</th><th>Bet</th><th>Fold</th><th>Call</th><th>Raise</th></tr></thead>
          <tbody>{[1,2,3].map(i => {
            const s = profile.streets[i];
            return <tr key={i}>
              <th scope="row"><button type="button" className="op-pick" disabled={!s.betOpp && !s.faced} onClick={() => viewHands('street-' + i, street(i) + ' decisions')}>{street(i)}<ChevronRight size={13}/></button></th>
              {['bet','fold','call','raise'].map(action => {
                const n = action === 'bet' ? s.betOpp : s.faced;
                return <td key={action}>{rate(s[action], n)}<small>{s[action]} / {n}</small></td>;
              })}
            </tr>;
          })}</tbody>
        </table>
        <p>Bet frequency uses unopened pots. Fold, call and raise use the first bet faced on each street.</p>
      </section>
    </div>
    <section className="op-block">
      <h3>Opening bet sizes <small>{plural(bets, 'bet')}</small></h3>
      {bets ? <>
        <p>Share of the pot before each postflop bet. Select a size to review matching hands.</p>
        <div className="op-bars">{profile.sizes.map((n, i) =>
          <button type="button" key={i} disabled={!n} aria-label={sizeLabels[i] + ', ' + plural(n, 'bet') + ', ' + rate(n, bets)}
            onClick={() => viewHands('size-' + i, sizeLabels[i] + ' · opening bets')}>
            <span>{sizeLabels[i]}</span><span className="op-track"><i style={{ width: 100 * n / bets + '%' }}/></span>
            <strong>{rate(n, bets)}</strong><span>{count(n)}</span>
          </button>)}</div>
      </> : <p>No postflop bets recorded for this player.</p>}
    </section>
    <Evidence key={filter.id} profile={filter.scoped ? matched : profile} filter={filter} reset={() => setFilter(initial)}
      target={evidence} onOpenHand={onOpenHand}/>
  </>;
}

function Lineup({ players, current, select }) {
  return <div className="op-block op-lineup">
    <p>Select an opponent to inspect their decisions at this table.</p>
    <table aria-label="Opponents this session">
      <thead><tr><th>Player</th><th>Hands</th><th>VPIP</th><th>PFR</th><th>3-bet</th></tr></thead>
      <tbody>{players.map(p => <tr key={p.key}>
        <th scope="row"><button className="op-pick" type="button" aria-pressed={p.key === current}
          onClick={() => select(p.key)}>{p.name}{p.suffix}<ChevronRight size={13}/></button></th>
        <td>{count(p.hands)}</td><td>{rate(p.vpip, p.acted)}</td>
        <td>{rate(p.pfr, p.acted)}</td><td>{rate(p.threeBet, p.chances)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function OpponentProfiles({ rows, selected, onSelect, onSolver, onOpenHand, sessionOnly = false,
  pro = true, directory, archive, missing = 0, wholeTable = false }) {
  const players = useMemo(() => {
    const list = opponentProfiles(rows, { directory, archive, wholeTable, free: !pro });
    const counts = new Map();
    for (const p of list) counts.set(p.name, (counts.get(p.name) || 0) + 1);
    // The same code as in Manage players. Older hands have only a nickname.
    const code = p => ' · ' + (p.ref ? '…' + p.ref.slice(-6) : 'unlinked');
    return list.map(p => ({ ...p, suffix: counts.get(p.name) > 1 ? code(p) : '' }));
  }, [rows, directory, archive, wholeTable, pro]);
  const [name, setName] = useState('');
  const profile = players.find(p => p.key === (selected ?? name)) || players[0];
  const lineup = sessionOnly && players.length > 1 && players.length <= 12;
  const select = value => { setName(value); onSelect?.(value); };
  const note = missing > 0 && <p className="rv-note">These stats leave out {plural(missing, 'hand')} without a saved replay or table history.
    Import the original file again and keep its replays to add them.</p>;
  if (!profile) return <>{note}<div className="stats-empty">
    <div className="stats-empty-title">No identifiable opponents</div>
    <div className="stats-empty-sub">Import a table or adjust the filters to see players with recorded decisions.</div>
  </div></>;
  return <div className="op-profiles">
    {note}
    {lineup && <Lineup players={players} current={profile.key} select={select}/>}
    <div className="op-row op-heading">
      <div>
        <h2>{profile.name}{profile.suffix}</h2>
        <p>{plural(profile.hands, 'hand')} observed · {plural(profile.sessions.size, 'session')}</p>
      </div>
      {players.length > 1 && !lineup && <PlayerPicker players={players} current={profile.key} select={select}/>}
    </div>
    <ScopedStudy pro={pro} key={JSON.stringify([profile.key, profile.hands, [...profile.tables.keys()], [...profile.positions.keys()], pro])}
      profile={profile} onSolver={onSolver} onOpenHand={onOpenHand}/>
    <p>{sessionOnly ? 'Based on this session only.' : 'Overlapping observations and saved hands count once.'}
      {' '}Table observations retain counts without a replay. Older hands without IDs are grouped separately by name.</p>
  </div>;
}
