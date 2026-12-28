import { useId, useLayoutEffect, useRef, useState } from 'react';
import './confirmDialog.css';

// Native dialogs keep keyboard focus on the active layer, even over a picker.
export function ModalDialog({ title, onCancel, className, children, ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const element = ref.current;
    if (element.showModal) element.showModal();
    else element.open = true; // DOMs without showModal, including jsdom
    element.querySelector('[data-initial-focus]')?.focus({ preventScroll: true });
    return () => {
      element.close?.();
      if (trigger?.isConnected) trigger.focus?.({ preventScroll: true });
    };
  }, []);

  function dismiss(event) {
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  }
  return <dialog ref={ref} className={'pl-modal ' + className} aria-modal="true" aria-label={title}
    onCancel={dismiss} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape') dismiss(event);
    }} {...props}>
    {children}
  </dialog>;
}

// The caller owns dismissal on success, so a failed async write can be retried.
export function ConfirmDialog({ title, action, children, phrase, disabled: blocked, onConfirm, onCancel }) {
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const description = useId();
  const disabled = blocked || pending || !!phrase && value !== phrase;

  async function confirm(event) {
    if (disabled || running.current || event.detail > 1) return;
    running.current = true;
    setPending(true);
    setError('');
    try {
      const result = await onConfirm();
      if (result?.ok === false) throw new Error(result.error);
    } catch (e) {
      running.current = false;
      setPending(false);
      setError(e.message || 'Could not complete this action. Try again.');
    }
  }

  return <ModalDialog className="pl-confirm" title={title} aria-describedby={description}
    onCancel={() => { if (!running.current) onCancel(); }}>
    <h2>{title}</h2>
    <div id={description} className="pl-confirm-description">{children}</div>
    {phrase && <label>Type <strong>{phrase}</strong> to confirm
      <input type="text" value={value} disabled={pending} autoComplete="off" spellCheck={false}
        autoCapitalize="characters" onChange={e => setValue(e.target.value)} />
    </label>}
    {error && <p role="alert">{error}</p>}
    <div className="pl-confirm-actions">
      <button type="button" className="btn btn-ghost" data-initial-focus disabled={pending} onClick={onCancel}>Cancel</button>
      <button type="button" className="btn btn-danger" disabled={disabled} onClick={confirm}>
        {pending ? 'Working…' : action}
      </button>
    </div>
  </ModalDialog>;
}
