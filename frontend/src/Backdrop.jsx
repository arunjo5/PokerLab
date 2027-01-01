import { useRef } from 'react';

// A drag that starts inside the dialog and ends outside also clicks the backdrop.
export function Backdrop({ onClose, children, ...props }) {
  const inside = useRef(false);
  return <div className="picker-overlay" {...props}
    onPointerDown={e => { inside.current = e.target !== e.currentTarget; }}
    onClick={e => { if (!inside.current && e.target === e.currentTarget) onClose(); }}>
    {children}
  </div>;
}
