import { Children, Fragment, isValidElement, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import './dropdown.css';

function optionsOf(children) {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement(child)) return [];
    if (child.type === Fragment) return optionsOf(child.props.children);
    const { value, disabled, children: text } = child.props;
    const label = Children.toArray(text).join('');
    return [{ value: String(value ?? label), label, disabled, count: child.props['data-count'] }];
  });
}

// Position the popup outside scrollable cards. Keep it in the active modal's
// accessibility tree, and leave room on all four edges of the visual viewport.
function position(trigger, list) {
  const rect = trigger.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft || 0) + 8;
  const top = (viewport?.offsetTop || 0) + 8;
  const right = left + (viewport?.width || window.innerWidth) - 16;
  const bottom = top + (viewport?.height || window.innerHeight) - 16;
  const below = bottom - rect.bottom - 6, above = rect.top - top - 6;
  Object.assign(list.style, {
    minWidth: Math.min(right - left, Math.max(rect.width, 160)) + 'px',
    maxWidth: Math.min(right - left, Math.max(rect.width, 380)) + 'px',
    maxHeight: Math.min(330, Math.max(above, below)) + 'px',
  });
  const y = below < list.offsetHeight && above > below
    ? rect.top - list.offsetHeight - 6 : rect.bottom + 6;
  list.style.left = Math.round(Math.max(left, Math.min(rect.left, right - list.offsetWidth))) + 'px';
  list.style.top = Math.round(Math.max(top, Math.min(y, bottom - list.offsetHeight))) + 'px';
}

// A select-only combobox. Keep DOM focus on the trigger and expose the
// keyboard cursor separately from the committed value until the user confirms.
export function Dropdown({ value, onChange, children, disabled, className = '', ...props }) {
  const options = useMemo(() => optionsOf(children), [children]);
  const trigger = useRef(null), list = useRef(null), prefix = useRef({});
  const id = useId();
  const [cursor, setCursor] = useState(null);
  const selected = Math.max(0, options.findIndex(opt => opt.value === String(value)));
  const current = options[selected];
  const first = options.findIndex(opt => !opt.disabled);
  const active = options[cursor] && !options[cursor].disabled ? cursor : first;
  const open = cursor !== null && first >= 0 && !disabled;

  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current, menu = list.current;
    const move = () => position(button, menu);
    const outside = event => {
      if (!button.contains(event.target) && !menu.contains(event.target)) setCursor(null);
    };
    const scroll = e => { if (e.target !== menu) move(); };
    move();
    const observer = typeof ResizeObserver !== 'undefined' && new ResizeObserver(move);
    // Content that loads above the button moves it without a scroll, but one of its containers grows.
    if (observer) for (let el = button; el; el = el.parentElement) observer.observe(el);
    const visibility = typeof IntersectionObserver !== 'undefined' &&
      new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) setCursor(null); });
    if (visibility) visibility.observe(button);
    window.addEventListener('resize', move);
    window.addEventListener('scroll', scroll, true);
    window.visualViewport?.addEventListener('resize', move);
    window.visualViewport?.addEventListener('scroll', move);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      if (observer) observer.disconnect();
      if (visibility) visibility.disconnect();
      prefix.current = {};
      window.removeEventListener('resize', move);
      window.removeEventListener('scroll', scroll, true);
      window.visualViewport?.removeEventListener('resize', move);
      window.visualViewport?.removeEventListener('scroll', move);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const menu = list.current, option = menu.children[active];
    const y = option.offsetTop, end = y + option.offsetHeight;
    if (y < menu.scrollTop + 4) menu.scrollTop = y - 4;
    else if (end > menu.scrollTop + menu.clientHeight - 4) menu.scrollTop = end - menu.clientHeight + 4;
  }, [active, open]);

  function choose(index) {
    const option = options[index];
    if (!option || option.disabled) return;
    setCursor(null);
    if (String(value) !== option.value) {
      const target = { name: props.name, value: option.value };
      onChange?.({ target, currentTarget: target });
    }
  }

  function keyDown(e) {
    if (e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key === 'Tab') {
      if (open) choose(active);
      return;
    }
    if (e.key === 'Escape' && open) {
      setCursor(null);
    } else if (e.altKey && e.key === 'ArrowUp' && open) {
      choose(active);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (open) choose(active);
      else setCursor(selected);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      let next = open ? active + step : selected;
      while (options[next]?.disabled) next += step;
      if (options[next]) setCursor(next);
      else if (!open) setCursor(first);
    } else if (e.key === 'Home' || e.key === 'End') {
      setCursor(e.key === 'Home' ? first : options.findLastIndex(opt => !opt.disabled));
    } else if (!e.altKey && e.key.length === 1) {
      const now = Date.now(), key = e.key.toLocaleLowerCase();
      const prior = now - prefix.current.time < 650 ? prefix.current.text : '';
      const text = prior === key ? key : prior + key;
      prefix.current = { text, time: now };
      const start = (open ? active : selected) + (text.length === 1 ? 1 : 0);
      for (let offset = 0; offset < options.length; offset++) {
        const index = (start + offset) % options.length;
        const opt = options[index];
        if (!opt.disabled && opt.label.toLocaleLowerCase().startsWith(text)) {
          setCursor(index);
          break;
        }
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return <>
    <button {...props} ref={trigger} type="button" role="combobox" disabled={disabled || first < 0}
      className={'dropdown ' + className} value={current?.value} aria-haspopup="listbox"
      aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open ? id + '-' + active : undefined}
      onBlur={() => setCursor(null)} onKeyDown={keyDown}
      onClick={e => { e.currentTarget.focus({ preventScroll: true }); setCursor(open ? null : selected); }}>
      <span className="dropdown-label">{current?.label}</span>
      <ChevronDown size={16} aria-hidden="true"/>
    </button>
    {open && createPortal(
      <div ref={list} className="dropdown-menu" id={id} role="listbox"
        aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']}
        onMouseDown={e => e.preventDefault()}>
        {options.map((opt, i) =>
          <div role="option" key={opt.value} data-value={opt.value} id={id + '-' + i}
            aria-selected={i === selected} aria-disabled={opt.disabled || undefined}
            className={'st-menu-item' + (i === active ? ' is-active' : '')}
            onPointerMove={e => { if (e.pointerType === 'mouse' && !opt.disabled) setCursor(i); }}
            onClick={() => choose(i)}>
            <span className="st-menu-label">{opt.label}</span>
            {opt.count != null && <span className="st-menu-count">{opt.count}</span>}
            {i === selected && <Check size={16} aria-hidden="true"/>}
          </div>)}
      </div>, trigger.current.closest('[aria-modal="true"]') || document.body)}
  </>;
}
