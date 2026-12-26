import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dropdown } from './Dropdown.jsx';

function Options({ change, disabled = false }) {
  const [value, setValue] = useState(0);
  return <form onSubmit={e => { e.preventDefault(); throw new Error('Dropdown submitted parent form'); }}>
    <label>Time per hand
      <Dropdown aria-label="Time per hand" value={value} name="time" disabled={disabled}
        onChange={e => { setValue(e.target.value); change?.(e.target); }}>
        <option value={0}>Untimed</option>
        <option disabled value={5}>5 seconds</option>
        <>
          {[10, 20, 30].map(v => <option key={v} value={v}>{v} seconds</option>)}
          <option value={60}>1 minute</option>
        </>
      </Dropdown>
    </label>
    <button type="button">Next</button>
  </form>;
}

const clock = () => screen.getByRole('combobox', { name: 'Time per hand' });
const selected = () => screen.getByRole('option', { selected: true });
const active = () => document.getElementById(clock().getAttribute('aria-activedescendant'));

describe('Themed dropdown', () => {
  it('opens a linked listbox, keeps focus and commits string values on selection', async () => {
    const user = userEvent.setup(), changed = vi.fn();
    render(<Options change={changed}/>);
    const button = clock();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    const list = screen.getByRole('listbox', { name: 'Time per hand' });
    expect(list.id).toBe(button.getAttribute('aria-controls'));
    expect(button).toHaveFocus();
    expect(within(list).getAllByRole('option')).toHaveLength(6);
    expect(selected()).toHaveTextContent('Untimed');
    await user.click(screen.getByRole('option', { name: '5 seconds' }));
    expect(changed).not.toHaveBeenCalled();
    await user.click(screen.getByRole('option', { name: '10 seconds' }));
    expect(changed).toHaveBeenCalledExactlyOnceWith({ name: 'time', value: '10' });
    expect(button).toHaveTextContent('10 seconds');
    expect(button).toHaveFocus();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('skips disabled items, cancels with Escape and supports type-ahead and Tab', async () => {
    const user = userEvent.setup();
    render(<Options/>);
    await user.tab();
    await user.keyboard('{Enter}{ArrowDown}');
    expect(active()).toHaveTextContent('10 seconds');
    expect(selected()).toHaveTextContent('Untimed');
    await user.keyboard('{End}');
    expect(active()).toHaveTextContent('1 minute');
    await user.keyboard('{Home}');
    expect(active()).toBe(selected());
    await user.keyboard('{ArrowDown}{Escape}');
    expect(clock()).toHaveValue('0');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('30{Enter}');
    expect(clock()).toHaveValue('30');
    await user.keyboard(' {ArrowUp}{Tab}');
    expect(clock()).toHaveValue('20');
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
  });

  it('keeps the list in a modal and dismisses on outside click without changing the value', () => {
    const change = vi.fn();
    const { unmount } = render(<div role="dialog" aria-modal="true"><Options change={change}/></div>);
    fireEvent.click(clock());
    const list = within(screen.getByRole('dialog')).getByRole('listbox');
    expect(list).toBeVisible();
    fireEvent.keyDown(clock(), { key: 'End' });
    fireEvent.pointerDown(document.body);
    expect(list).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(clock());
    unmount();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('disables controls without a selectable option', () => {
    render(<Dropdown aria-label="Player" value=""><option disabled value="">No players</option></Dropdown>);
    expect(screen.getByRole('combobox')).toBeDisabled();
  });
});
