import { Dropdown } from './Dropdown.jsx';

// Analytics and the solver include a sample count alongside each choice.
export function Menu({ value, options, onChange, label }) {
  return <div className="st-menu-wrap">
    <Dropdown className="btn st-menu-trigger" aria-label={label}
      value={value} onChange={e => onChange(e.target.value)}>
      {options.map(o =>
        <option key={o.value} value={o.value} data-count={o.count}>{o.label}</option>)}
    </Dropdown>
  </div>;
}
