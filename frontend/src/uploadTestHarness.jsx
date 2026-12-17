import { useState } from 'react';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { UploadModal, SaveHandsDialog } from './UploadModal.jsx';

// The app opens the picker from Review. Exercise it directly here with the
// same scan that Review would receive, keeping intake and saving observable.
export function renderModal(maxHands = 50) {
  const onClose = vi.fn(), onScreen = vi.fn(), onConfirm = vi.fn();
  function Dialogs() {
    const [open, setOpen] = useState(true);
    const [scan, setScan] = useState(null);
    function close() {
      setOpen(false);
      setScan(null);
      onClose();
    }
    return <>
      <UploadModal open={open && !scan} onClose={close} onScreen={result => {
        onScreen(result);
        setScan(result);
      }} />
      {scan && <SaveHandsDialog scan={scan} maxHands={maxHands} onClose={close} onConfirm={onConfirm} />}
      {!open && <button onClick={() => setOpen(true)}>Reopen upload</button>}
    </>;
  }
  return { ...render(<Dialogs />), onClose, onScreen, onConfirm };
}
