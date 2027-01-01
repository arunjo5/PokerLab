import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Dropdown } from './Dropdown.jsx';
import './people.css';

function Match({ person, edits, set, directory }) {
  const { id, name, ref, profile, aliases, maybe, conflicts } = person;
  const edit = edits[ref] || {};
  const peers = [...directory.people.values()].filter(p => !p.profile && !edits[p.ref]?.target &&
    !edits[p.ref]?.peer && p.ref !== ref && !conflicts.has(p.ref));
  const joined = Object.values(edits).some(e => e.peer === id);
  function choose(value) {
    if (value.startsWith('peer:')) set({ peer: value.slice(5) });
    else set({ target: value });
  }
  return <div className="pl-match">
    <div><strong>{profile?.name || name}</strong><small>{aliases.join(' · ')} · …{id.slice(-5)}</small></div>
    {profile ? <span className="pl-muted">{profile.isSelf ? 'You' : 'Recognized'}</span> :
      <div className="pl-match-fields">
        {maybe && !edit.target && !edit.peer && !joined &&
          <button type="button" className="link-btn" onClick={() => choose(maybe.id)}>Maybe: {maybe.isSelf ? 'you (' + maybe.name + ')' : maybe.name}?</button>}
        {!joined && <Dropdown aria-label={'Profile for ' + name} value={edit.target || (edit.peer ? 'peer:' + edit.peer : '')}
          onChange={e => choose(e.target.value)}>
          <option value="">Separate player</option>
          {directory.profiles.filter(p => !p.refs.some(r => conflicts.has(r.ref))).map(p =>
            <option value={p.id} key={p.id}>{p.name}{p.isSelf ? ' · You' : ''}</option>)}
          {peers.map(p => <option value={'peer:' + p.id} key={p.id}>Same as {edits[p.ref]?.name || p.name} · …{p.id.slice(-5)}</option>)}
        </Dropdown>}
        {!edit.target && !edit.peer && <input aria-label={'Display name for ' + name} maxLength={80}
          placeholder={name} value={edit.name ?? ''} onChange={e => set({ name: e.target.value })}/>}
      </div>}
  </div>;
}

export function PlayerMatch({ directory, edits, change, ledgerOnly }) {
  const [query, search] = useState('');
  const [expanded, setExpanded] = useState(false);
  if (!directory) return null;
  const people = [...directory.people.values()].filter(p => p.aliases.concat(p.profile?.name || '').join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const pending = people.filter(p => !p.profile && !edits[p.ref]?.target && !edits[p.ref]?.peer && p.maybe).length;
  return <details className="pl-match-panel" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>Match players {pending > 0 && <small>{pending} suggested</small>}<ChevronDown size={15}/></summary>
    {expanded && <>
    <p>Give guests a name or link them to someone you know. {ledgerOnly ?
      'These choices apply to this import only. To remember them, add the hand log and save the session.' :
      'Save the session or the table’s player stats to remember these choices.'}</p>
    {directory.people.size > 8 && <input type="search" aria-label="Find player" placeholder="Find player" value={query} onChange={e => search(e.target.value)}/>}
    <div className="pl-scroll">
      {people.map(p => <Match key={p.ref} person={p} directory={directory} edits={edits}
        set={edit => change({ ...edits, [p.ref]: edit })}/>)}
    </div>
    </>}
  </details>;
}
