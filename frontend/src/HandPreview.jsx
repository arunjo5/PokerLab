import { useMemo } from 'react';
import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { CardChip, SUIT_NAME } from './Cards.jsx';
import { ModalDialog } from './ConfirmDialog.jsx';
import { ReplayEngine } from './replayerEngine.js';
import { reviewAmount, unitFor } from './reviewSession.js';
import './handPreview.css';

export function PreviewCards({ label, cards }) {
  const description = cards.map(card => (card.v === 'T' ? '10' : card.v) + ' of ' + SUIT_NAME[card.s]).join(', ');
  return <span className="preview-cards" role="img" aria-label={label + ' · ' + description}>
    {cards.map((card, i) => <CardChip key={i} card={card}/>)}
  </span>;
}

function HandDetails({ hand }) {
  const { setup, actions, board, board2, board3, won, bounty, cashOut, hero } = hand.replay;
  const unit = unitFor(hand.replay);
  const amount = n => reviewAmount(n, unit);
  const frames = useMemo(() => ReplayEngine.buildReplay(setup, actions, board, !!board2), [setup, actions, board, board2]);
  const last = frames.at(-1);
  const payouts = Object.entries(won || {}).filter(([, value]) => value > 0);
  const returnedBlind = last.handOver && last.pot === 0 && setup.posts?.length === 1 &&
    won?.[setup.posts[0].seat] === 0;
  const net = hero != null && (payouts.length || returnedBlind) ?
    (won[hero] ?? 0) + (bounty?.[hero] || 0) + (Number(cashOut?.[hero]) || 0) - last.committed[hero] : null;
  const heroCards = setup.seats[hero]?.cards;
  return <>
    <div className="preview-summary">
      {hero != null && <div>Your hand
        {heroCards?.length ? <PreviewCards label="Your hand" cards={heroCards}/> : <strong>Unknown</strong>}
      </div>}
      <div>Board
        {board.length ? <PreviewCards label="Board" cards={board}/> : <strong>Pre-flop</strong>}
        {!!board2?.length && <PreviewCards label="Second board" cards={board2}/>}
        {!!board3?.length && <PreviewCards label="Third board" cards={board3}/>}
      </div>
      <div>Pot<strong>{amount(last.pot)}</strong></div>
      {hero != null && <div>Net result<strong className={net > 0 ? 'won' : net < 0 ? 'lost' : ''}>
        {reviewAmount(net, unit, true)}
      </strong></div>}
    </div>
    <table>
      <thead><tr><th>Seat</th><th>Player</th><th>Cards</th><th>Starting stack</th></tr></thead>
      <tbody>{setup.seats.map((seat, i) => <tr key={i}>
        <td>{ReplayEngine.posLabel(setup, i)}</td>
        <td>{ReplayEngine.nameOrPos(setup, i)}{i === hero && <span> · You</span>}</td>
        <td>{seat.cards?.length ? <PreviewCards label={seat.name + ' cards'} cards={seat.cards}/> : '—'}</td>
        <td>{amount(seat.stack)}</td>
      </tr>)}</tbody>
    </table>
    {ReplayEngine.STREET_NAMES.map(street => {
      const steps = frames.filter(frame => frame.kind === 'action' && frame.streetName === street);
      if (!steps.length) return null;
      return <section key={street}>
        <h3>{street}</h3>
        <ol>{steps.map((step, i) => <li key={i} className={step.actingSeat === hero ? 'is-hero' : ''}>{step.label}</li>)}</ol>
      </section>;
    })}
    {payouts.length > 0 && <section><h3>Result</h3>
      {payouts.map(([i, value]) => <div key={i}>{ReplayEngine.nameOrPos(setup, Number(i))} collected {amount(value)}</div>)}
      {Object.entries(bounty || {}).map(([i, value]) => <div key={'bounty-' + i}>{ReplayEngine.nameOrPos(setup, Number(i))} {value < 0 ? 'paid' : 'collected'} {amount(Math.abs(value))} for the 7-2 bounty</div>)}
      {Object.entries(cashOut || {}).map(([i, value]) => <div key={'cash-out-' + i}>{ReplayEngine.nameOrPos(setup, Number(i))} cash-out {reviewAmount(value, unit, true)}</div>)}
    </section>}
  </>;
}

export function HandPreview({ hands, index, setIndex, selected, atCap, onToggle, onClose }) {
  const hand = hands[index];
  const title = hand.name || 'Hand #' + hand.number;
  function step(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      setIndex(Math.max(0, Math.min(hands.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1))));
    }
  }
  return <ModalDialog className="hand-preview" title={title} onCancel={onClose} onKeyDownCapture={step}>
    <div className="preview-header">
      <div aria-live="polite" aria-atomic="true">
        <h2>{title}</h2>
        <span>{hand.summary.stakes} · {index + 1} of {hands.length}</span>
      </div>
      <button className="icon-btn" disabled={!index} aria-label="Previous hand" onClick={() => setIndex(index - 1)}>
        <ChevronLeft size={18}/>
      </button>
      <button className="icon-btn" disabled={index === hands.length - 1} aria-label="Next hand" onClick={() => setIndex(index + 1)}>
        <ChevronRight size={18}/>
      </button>
      <button className="icon-btn" data-initial-focus aria-label="Close preview" onClick={onClose}><X size={18}/></button>
    </div>
    <div className="preview-body" key={hand.id} tabIndex={0} role="region" aria-label="Hand details">
      <HandDetails hand={hand}/>
    </div>
    <div className="preview-footer">
      <button className="btn btn-ghost" onClick={onClose}>Back to list</button>
      <button className={'btn ' + (selected ? 'btn-ghost' : 'btn-primary')} disabled={atCap && !selected}
        onClick={() => onToggle(hand)} aria-pressed={selected}>
        {selected ? <><Check size={16}/>Deselect hand</> : atCap ? 'Limit reached' : 'Select hand'}
      </button>
    </div>
  </ModalDialog>;
}
