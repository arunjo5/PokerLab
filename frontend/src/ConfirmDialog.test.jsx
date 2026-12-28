import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog.jsx';

function Example({ onConfirm }) {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Reset all</button>
    {open && <ConfirmDialog title="Reset everything?" action="Reset" onCancel={() => setOpen(false)}
      onConfirm={onConfirm} phrase="RESET">Removes saved data.</ConfirmDialog>}
  </>;
}

describe('destructive confirmation', () => {
  it('focuses Cancel and safely restores trigger focus on Escape', () => {
    const onConfirm = vi.fn();
    render(<Example onConfirm={onConfirm}/>);
    const button = screen.getByText('Reset all');
    button.focus();
    fireEvent.click(button);
    expect(screen.getByText('Cancel')).toHaveFocus();
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('Removes saved data.');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('requires an explicit click, prevents duplicate requests, and allows retry after failure', async () => {
    let finish;
    const onConfirm = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<Example onConfirm={onConfirm}/>);
    fireEvent.click(screen.getByText('Reset all'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'RESET' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Reset'));
    expect(screen.getByText('Cancel')).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(screen.getByText('Working…'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    finish({ ok: false, error: 'Write failed' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Write failed');
    fireEvent.click(screen.getByText('Reset'));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
