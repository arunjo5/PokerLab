import { useState, useRef, useEffect, useCallback } from 'react';

// state that resets itself after `ms`. a new flash restarts the clock and
// unmount cancels it, so nothing fires into a tree that's gone
export function useFlash(ms, initial = null) {
  const [value, setValue] = useState(initial);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = useCallback((v) => {
    clearTimeout(timer.current);
    setValue(v);
    timer.current = setTimeout(() => setValue(initial), ms);
  }, [ms, initial]);
  return [value, flash, setValue];
}

// An inline editor replaces its button. After Enter or Escape the new button gets the focus back.
export function useReturnFocus(editing) {
  const button = useRef(null);
  const wanted = useRef(false);
  useEffect(() => {
    if (editing || !wanted.current) return;
    wanted.current = false;
    button.current?.focus({ preventScroll: true });
  }, [editing]);
  return [button, () => { wanted.current = true; }];
}

// Continue at a heading that has just appeared. An open dialog keeps the focus.
export function focusHeading(heading) {
  if (!document.querySelector('[aria-modal="true"]')) heading.focus({ preventScroll: true });
}
