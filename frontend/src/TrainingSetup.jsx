import { Dropdown } from './Dropdown.jsx';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChartNoAxesColumn, Club, Crosshair, Diamond, Grid3X3,
  Layers, LockKeyhole, Percent, Play, SlidersHorizontal, Spade } from 'lucide-react';
import { ReplayEngine } from './replayerEngine.js';
import { loadOpponentReads, selectedRead, tableLabel } from './opponentReads.js';
import { sessionName } from './sessionStats.js';
import { reviewPlayers, sessionHands, sessionIndex } from './reviewSession.js';
import { screenRows } from './sessionScreen.js';
import { modes, defaults, profiles, ratesFor, estimatedRates, countLabel, titleCase, FREE_DAILY } from './training.js';
import { exercise, makeSet, personalSet } from './trainingDrills.js';
import { TrainingTable } from './TrainingExercise.jsx';

const icons = { preflop: Spade, equity: ChartNoAxesColumn, odds: Percent, river: Diamond,
  sizing: Layers, ranges: Grid3X3, exploit: Crosshair, texture: Club };

function Select({ title, value, options, change }) {
  return <label className="tr-field">{title}
    <Dropdown aria-label={title} value={value} onChange={e => change(e.target.value)}>
      {options.map(option => {
        const [v, label] = Array.isArray(option) ? option : [option, titleCase(option)];
        return <option key={v} value={v}>{label}</option>;
      })}
    </Dropdown>
  </label>;
}

function Observed({ account, select }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [index, setIndex] = useState('');
  const [size, setSize] = useState('');
  useEffect(() => {
    let active = true;
    loadOpponentReads(account).then(items => {
      if (active) setList(items.filter(r => r.betOpp + r.faced >= 20));
    }).catch(() => { if (active) setError('Could not load saved opponent data. Try another profile.'); });
    return () => { active = false; };
  }, [account]);
  if (error) return <p className="tr-error">{error}</p>;
  if (!list) return <p role="status">Reading saved river actions…</p>;
  if (!list.length) return <p>No opponent has 20 recorded river opportunities yet. Pick another profile or save more hands.</p>;
  const player = selectedRead(list[index], size);
  const tables = Object.entries(list[index]?.tables || {});
  const enough = player && player.betOpp + player.faced >= 20;
  return <>
    <Select title="Saved opponent" value={index} options={[['', 'Choose a player'],
      ...list.map((p, i) => [i, p.name + ' · ' + countLabel(p.hands)])]}
      change={i => { setIndex(i); setSize(''); select(list[i]); }}/>
    {tables.length > 1 && <Select title="Starting table size" value={size}
      options={[['','All table sizes'], ...tables.map(([n,t]) => [n, tableLabel(n) + ' · ' + countLabel(t.hands)])]}
      change={n => {
        setSize(n);
        const sample = selectedRead(list[index], n);
        select(sample.betOpp + sample.faced >= 20 ? sample : null);
      }}/>}
    {player && (enough ? <p>Based on {player.betOpp} chances to bet and {player.faced} bets faced. Each rate blends in 20 baseline observations to temper small samples.</p> :
      <p role="status">Only {player.betOpp + player.faced} of 20 required river opportunities at this table size. Try another sample.</p>)}
  </>;
}

function Opponents({ config, edit, account, observed, setObserved }) {
  const { profile, rates } = config;
  const custom = profile === 'custom';
  return <section className="tr-opponent">
    <Select title="Opponent" value={profile} change={profile => {
      setObserved(false);
      edit({ profile, rates: ratesFor(profile) });
    }} options={[...Object.entries(profiles).map(([id, p]) => [id, p.name]),
      ['custom', 'Custom frequencies'], ['imported', 'From saved hands']]}/>
    {profile === 'imported' && <Observed account={account} select={player => {
      setObserved(!!player);
      if (player) edit({ rates: estimatedRates(player) });
    }}/>}
    {profile !== 'balanced' && (profile !== 'imported' || observed) &&
      <div className="tr-rates">
        {Object.entries({ bet: 'Bet if checked to', fold: 'Fold to bet', raise: 'Raise vs bet' }).map(([k, label]) =>
          <label key={k}><span>{label}</span><b>{rates[k]}%</b>
            {custom && <input type="range" aria-label={label} min="0"
              max={k === 'bet' ? 100 : 100 - rates[k === 'fold' ? 'raise' : 'fold']}
              value={rates[k]} onChange={e => edit({ rates: { ...rates, [k]: Number(e.target.value) } })}/>}
          </label>)}
        <small>Calls {100 - rates.fold - rates.raise}% when facing a bet.</small>
      </div>}
  </section>;
}

function Options({ mode, config, edit }) {
  const pre = mode === 'preflop';
  const headsUp = pre && config.seats === 2;
  const seats = ReplayEngine.positionsForCount(config.seats);
  const forced = pre && !headsUp && ['UTG', 'BB'].includes(config.position);
  return <>
    <Select title="Difficulty" value={config.difficulty} options={['basic', 'intermediate', 'advanced']}
      change={difficulty => edit({ difficulty })}/>
    <label className="tr-field">Stack (bb)
      <input type="number" min="5" max="500" value={config.stack} onChange={e => edit({ stack: e.target.value === '' ? '' : +e.target.value })}/>
    </label>
    {pre && <>
      <Select title="Table" value={config.seats} options={[[2,'Heads-up'],[6,'6-max'],[9,'9-max']]}
        change={n => edit({ seats: +n, position: 'any', decision: 'any' })}/>
      <Select title="Position" value={config.position} options={['any', ...seats]}
        change={position => edit({ position, decision: 'any' })}/>
    </>}
    {['equity', 'odds', 'ranges', 'texture'].includes(mode) &&
      <Select title="Street" value={config.street} options={['any', 'flop', 'turn', ...(mode === 'equity' ? [] : ['river'])]}
        change={street => edit({ street })}/>}
    {!forced && ['preflop', 'river', 'exploit'].includes(mode) &&
      <Select title="Decision" value={config.decision}
        options={headsUp ? ['any',
          ...(config.position === 'BB' ? [] : [['leading', 'Button first in'], ['vs3bet', 'Facing a 3-bet']]),
          ...(config.position === 'BTN' ? [] : [['facing', 'Facing an open'], ['vsLimp', 'Facing a limp']]),
        ] : ['any', ['facing', pre ? 'Facing an open' : 'Facing a bet'], ['leading', pre ? 'First in' : 'First to act']]}
        change={decision => edit({ decision })}/>}
  </>;
}

export function SessionControls({ count, limit, setCount, seconds, setSeconds, deferred, setDeferred, pro }) {
  return <div className="tr-fields tr-session-fields">
    <label className="tr-field">Hands
      <input type="number" aria-label="Number of hands" min="1" max={limit} step="1" value={count}
        onChange={e => setCount(e.target.value === '' ? '' : +e.target.value)}/>
    </label>
    {pro && <>
      <Select title="Time per hand" value={seconds} options={[[0,'Untimed'],[10,'10 seconds'],[20,'20 seconds'],[30,'30 seconds'],[60,'1 minute']]}
        change={value => setSeconds(+value)}/>
      <Select title="Feedback" value={deferred ? 'end' : 'instant'} options={[[ 'instant', 'After each hand' ],['end','At the end']]}
        change={value => setDeferred(value === 'end')}/>
    </>}
  </div>;
}

export function sessionOptions(limit) {
  return { count: Math.min(5, limit), seconds: 0, deferred: false };
}

function Setup({ account, mode, start, pro, remaining, upgrade, busy }) {
  const locked = !pro && modes[mode].pro;
  const limit = pro ? 100 : Math.min(mode === 'river' ? 1 : 10, remaining);
  const [options, setOptions] = useState(() => sessionOptions(limit));
  const [config, setConfig] = useState(() => defaults(mode));
  const [observed, setObserved] = useState(false);
  const [custom, setCustom] = useState(false);
  const edit = changes => setConfig(prev => ({ ...prev, ...changes }));
  const { count, seconds, deferred } = options;
  const valid = config.stack >= 5 && config.stack <= 500 && Number.isInteger(config.stack);
  const preview = useMemo(() => exercise(makeSet(mode, { ...config, stack: valid ? config.stack : 100 }, 1, 'sample')[0]), [mode, config, valid]);
  const cannotStart = busy || !valid || !Number.isInteger(count) || count < 1 || count > limit ||
    (config.profile === 'imported' && !observed);
  const advanced = pro && (custom || !!seconds || deferred || JSON.stringify(config) !== JSON.stringify(defaults(mode)));

  return <section className="tr-panel tr-setup" aria-label="Session setup">
    <div className="tr-between">
      <h2>{modes[mode].name}</h2>
      {pro && <button className="tr-text" aria-expanded={custom} onClick={() => setCustom(!custom)}>
        <SlidersHorizontal size={15}/>{custom ? 'Hide settings' : 'Customize'}
      </button>}
    </div>
    {!custom && <TrainingTable drill={preview} preview/>}
    {locked ? <>
      <p>Pro includes {modes[mode].name.toLowerCase()}, custom training sessions and solver feedback on supported rivers.</p>
      <button className="btn btn-primary tr-wide" onClick={upgrade}>See Pro <ArrowRight size={16}/></button>
    </> : !limit ? <>
      <p>You’ve used today’s {FREE_DAILY} exercises. The next set opens at midnight UTC. You can still practice the top five hands in your own sessions.</p>
      <button className="btn btn-primary tr-wide" onClick={upgrade}>See Pro</button>
    </> : <>
      {custom && <div className="tr-fields"><Options mode={mode} config={config} edit={edit}/></div>}
      {pro && (mode === 'exploit' || mode === 'river' && (custom || config.profile !== 'balanced')) &&
        <Opponents config={config} edit={edit} account={account} observed={observed} setObserved={setObserved}/>}
      <SessionControls {...options} limit={limit} pro={pro}
        setCount={count => setOptions({ ...options, count })} setSeconds={seconds => setOptions({ ...options, seconds })}
        setDeferred={deferred => setOptions({ ...options, deferred })}/>
      {mode === 'equity' && config.difficulty !== 'basic' && <small>Hands alternate between an exposed opponent and a range. Choose at least two to practice both.</small>}
      {!valid && <p className="tr-error">Choose a stack of 5 to 500 whole big blinds.</p>}
      {(!Number.isInteger(count) || count < 1 || count > limit) &&
        <p className="tr-error">Choose between 1 and {limit} hands.</p>}
      {!pro && <small>{mode === 'river' ? 'One-hand river preview. ' : ''}Starting uses {count || 0} of your {remaining} remaining exercises.</small>}
      <button className="btn btn-primary tr-wide" disabled={cannotStart}
        onClick={() => start({ mode, config, count, seconds, deferred, custom: advanced })}>
        <Play size={14} fill="currentColor"/>Start training
      </button>
    </>}
  </section>;
}

export function Practice({ mode, choose, personal, ...props }) {
  return <div className="tr-dashboard">
    <div>
      <button className="tr-personal" onClick={personal}>
        <span className="tr-personal-mark"><Layers size={21}/></span>
        <span><strong>Practice your hands</strong><small>Replay decisions from a saved session or import a new one.</small></span>
        <ArrowRight size={19}/>
      </button>
      <div className="tr-modes" role="group" aria-label="Training modes">
        {Object.entries(modes).map(([key, item]) => {
          const Icon = icons[key];
          return <button key={key} aria-pressed={key === mode} onClick={() => choose(key)}>
            <span><Icon size={18}/>{!props.pro && item.pro && <LockKeyhole size={13}/>}</span>
            <strong>{item.name}</strong><small>{item.copy}</small>
          </button>;
        })}
      </div>
    </div>
    <Setup key={mode + props.pro + props.remaining} mode={mode} {...props}/>
  </div>;
}

export function PersonalSetup({ source, temporary, pro, start, busy, onImport, navigate }) {
  const [sessions, setSessions] = useState([]);
  const [session, choose] = useState(source?.temporary || !source && temporary ? 'current' : source?.session || '');
  const [selection, setSelection] = useState(source?.rows ? { ranked: source.rows } : null);
  const [player, setPlayer] = useState('');
  const [choices, setChoices] = useState([]);
  const [failed, setFailed] = useState('');
  const [refresh, retry] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      setLoading(true);
      setFailed('');
      try {
        if (!session) {
          const data = (await sessionIndex(signal)).filter(s => s.replays !== 0 && s.complete !== false);
          if (signal.aborted) return;
          setSessions(data);
          if (data.length) choose(data[0].id);
          return;
        }
        if (session !== 'current' && !sessions.length && !source?.rows) return;
        if (selection) return;
        const data = session === 'current' ? temporary?.scan : await sessionHands(session, signal);
        if (!data) { choose(''); return; }
        if (signal.aborted) return;
        const rows = data.rows.filter(row => row.replay);
        const roster = reviewPlayers(rows);
        setChoices(roster.choices);
        if (!roster.hero && !player) return;
        const report = data.report || await screenRows(rows, player || null, { signal });
        if (!signal.aborted) setSelection({ ranked: report.ranked, limited: data.previewLimit != null });
      } catch (e) { if (!signal.aborted) setFailed(e.message); }
      finally { if (!signal.aborted) setLoading(false); }
    }
    read();
    return () => controller.abort();
  }, [source, session, player, temporary?.scan, refresh, selection, sessions.length]);

  const entries = useMemo(() => personalSet(selection?.ranked || [], pro && !selection?.limited, session === 'current' ? temporary : null),
    [selection, pro, session, temporary]);
  const [offset, setOffset] = useState(0);
  const set = entries.slice(offset, offset + 100);
  const [seconds, setSeconds] = useState(0);
  const [deferred, setDeferred] = useState(false);
  const [amount, setAmount] = useState(null);
  const limit = set.length;
  const count = amount ?? limit;
  const change = id => { choose(id); setSelection(null); setPlayer(''); setChoices([]); setOffset(0); setAmount(null); };
  return <section className="tr-panel tr-personal-setup">
    <div className="tr-between">
      <h2>Practice your hands</h2>
      <button className="btn btn-ghost" onClick={onImport}>Import session</button>
    </div>
    <p>Start at your key decisions with the outcome hidden. Only hands with known hole cards and a playable decision qualify.</p>
    {!source?.rows && session === 'current' && temporary && <div className="tr-between">
      <strong>{sessionName(temporary.session)} · Current import</strong>
      <button className="tr-text" onClick={() => change('')}>Saved sessions</button>
    </div>}
    {session !== 'current' && sessions.length > 0 &&
      <Select title="Saved session" value={session} change={change}
        options={sessions.map(s => [s.id, sessionName(s) + ' · ' + countLabel(s.hands)])}/>}
    {session !== 'current' && temporary && <button className="tr-text" onClick={() => change('current')}>Use current import</button>}
    {choices.length > 0 && <Select title="Review as" value={player} change={id => { setPlayer(id); setSelection(null); setOffset(0); setAmount(null); }}
      options={[[ '', 'Choose your player' ], ...choices.map(c => [c.key, c.label + ' · ' + countLabel(c.count)])]}/>}
    {loading ? <p role="status">Finding playable decisions…</p> :
      failed ? <div role="alert">{failed} <button className="tr-text" onClick={() => retry(n => n + 1)}>Try again</button></div> :
      !session ? <p>Import a hand history to start your first session.</p> :
      selection && !entries.length || !selection && !choices.length ?
        <p>No playable key hands here. Try a different session or choose a standalone exercise.</p> :
      entries.length > 0 && <>
        <div className="tr-between">
          <strong>{countLabel(entries.length)} available</strong>
          {!pro && <button className="tr-text" onClick={() => navigate('plans')}>Top five on Free · See Pro</button>}
        </div>
        {entries.length > 100 && <Select title="Practice set" value={offset}
          options={Array.from({ length: Math.ceil(entries.length / 100) }, (_, i) =>
            [i * 100, 'Hands ' + (i * 100 + 1) + '–' + Math.min((i + 1) * 100, entries.length)])}
          change={n => { setOffset(+n); setAmount(null); }}/>}
        <SessionControls pro={pro} count={count} limit={limit} setCount={setAmount} seconds={seconds} setSeconds={setSeconds}
          deferred={deferred} setDeferred={setDeferred}/>
        {session === 'current' && <small>Unsaved hands and their bookmarks stay in this tab while this import is open.</small>}
        <button className="btn btn-primary tr-wide" disabled={busy || count < 1 || count > limit || !Number.isInteger(count)}
          onClick={() => start({ mode: 'personal', entries: set.slice(0, count), seconds, deferred, custom: false })}>
          <Play size={15} fill="currentColor"/>Start practice
        </button>
      </>}
  </section>;
}
