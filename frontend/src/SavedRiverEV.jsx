import { useMemo, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Play, Search } from 'lucide-react';
import { PlayingCard, SUIT_GLYPH } from './Cards.jsx';
import { screenHand } from './handReview.js';
import { playedTime } from './historyDates.js';
import { handLabel, sessionName } from './sessionStats.js';
import { answerLabel, countLabel } from './training.js';
import { personalDrill } from './trainingPersonal.js';
import { trainingSolve } from './trainingSolve.js';
import TrainingSolve from './TrainingSolve.jsx';
import './savedRiverEV.css';

const PAGE = 4;
const bb = value => +value.toFixed(2) + ' bb';

// Prepare only supported decisions. trainingSolve validates a spot and builds
// its job description. Only the selected TrainingSolve starts a solver worker.
function decisionsFor({ id, replay, name, playedAt }) {
  const hero = replay?.hero;
  if (!Number.isInteger(hero) || replay.heroAbsent || replay.board?.length !== 5 ||
      replay.setup?.seats?.[hero]?.cards?.length !== 2) return [];
  const info = screenHand(replay, hero);
  if (!info) return [];
  const spots = [];
  for (const { street, frame } of info.decisions) {
    if (street !== 3) continue;
    const drill = personalDrill({ replay, hero, decisions: info.decisions }, frame);
    if (!drill || drill.river?.players !== 2 || !trainingSolve(drill, drill.original).job) continue;
    const label = handLabel(name);
    // Older imports kept the upload time in session.at.
    const at = replay.session?.playedAt ?? playedTime({ playedAt, replay });
    const session = sessionName({ ...replay.session, at });
    const action = answerLabel(drill, drill.original);
    const search = [label, session, action, drill.seats[hero].pos].join(' ').toLowerCase();
    spots.push({ id, frame, key: id + ':' + frame, drill, action, label, session, search });
  }
  return spots;
}

function Cards({ label, cards }) {
  return <div className="saved-ev-cards" role="img" aria-label={label + ' ' + cards.map(c => c.v + SUIT_GLYPH[c.s]).join(' ')}>
    {cards.map(c => <PlayingCard key={c.v + c.s} card={c} size="xs"/>)}
  </div>;
}

function Decisions({ rows, onOpenHand, onSolver }) {
  const choices = useMemo(() => rows.flatMap(decisionsFor), [rows]);
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  if (!choices.length) return <p role="status">No supported decisions. Use a saved heads-up river with your cards, stack sizes and action recorded.</p>;
  if (selected && choices.includes(selected)) {
    const { id, label, drill, session, action } = selected;
    return <>
      <div className="saved-ev-row">
        <button className="link-btn" onClick={() => setSelected(null)}><ArrowLeft size={14}/>All decisions</button>
        <button className="link-btn" onClick={() => onOpenHand(id, selected.frame)}><Play size={13}/>Replay hand</button>
      </div>
      <div className="saved-ev-row">
        <div><strong>{label} · {session}</strong>
          <p>{drill.seats[drill.hero].pos} · Pot {bb(drill.pot)} · Played {action}</p>
        </div>
        <div className="saved-ev-table">
          <Cards label="Your hand" cards={drill.seats[drill.hero].cards}/>
          <Cards label="Board" cards={drill.board}/>
        </div>
      </div>
      <TrainingSolve drill={drill} answer={drill.original} onSolver={onSolver}/>
    </>;
  }
  const matches = choices.filter(c => c.search.includes(query.trim().toLowerCase()));
  const pages = Math.ceil(matches.length / PAGE);
  const index = Math.max(0, Math.min(page, pages - 1));
  return <>
    <div className="saved-ev-row">
      <label><Search size={15}/><input type="search" aria-label="Search river decisions" placeholder="Hand, session or action"
        value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}/></label>
      <span role="status">{countLabel(matches.length, 'decision')}</span>
    </div>
    {matches.slice(index * PAGE, (index + 1) * PAGE).map(spot =>
      <div className="saved-ev-option" key={spot.key}>
        <div><strong>{spot.label}</strong><p>{spot.session}</p></div>
        <div>{spot.drill.seats[spot.drill.hero].pos} · {spot.action}<p>Pot {bb(spot.drill.pot)}</p></div>
        <button className="btn btn-ghost" aria-label={`Compare EV for ${spot.label} · ${spot.action}`} onClick={() => setSelected(spot)}>Compare EV</button>
      </div>)}
    {pages > 1 && <div className="saved-ev-pages">
      <button className="btn" disabled={!index} aria-label="Previous decisions" onClick={() => setPage(index - 1)}><ChevronLeft size={15}/></button>
      <span>{index + 1} / {pages}</span>
      <button className="btn" disabled={index + 1 >= pages} aria-label="Next decisions" onClick={() => setPage(index + 1)}><ChevronRight size={15}/></button>
    </div>}
  </>;
}

export function SavedRiverEV({ rows, onOpenHand, onSolver }) {
  const [open, setOpen] = useState(false);
  return <section className="saved-ev" aria-label="Saved river decisions">
    <div className="saved-ev-row">
      <div>
        <h2>River EV from saved hands</h2>
        <p>Compare your recorded action with alternatives using editable example ranges. EV estimates ignore revealed opponent cards and actual winnings.</p>
      </div>
      <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close decisions' : 'Browse decisions'}</button>
    </div>
    {open && <Decisions rows={rows} onOpenHand={onOpenHand} onSolver={onSolver}/>}
  </section>;
}
