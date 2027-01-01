import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SaveHandsDialog } from './UploadModal.jsx';

const cards = values => values.map(c => ({ v: c[0], s: c[1] }));
function row(number) {
  const heroCards = cards(['As', 'Ad']);
  const board = cards(['Th', '3s', '5c', 'Qh', '2d']);
  return {
    id: 'hand-' + number, number,
    summary: { players: ['user_test01', 'James'], stakes: '$0.5/$1', board, heroCards },
    replay: {
      hero: 0, board, won: { 0: 200 },
      setup: { cents: true, sb: 50, bb: 100, seats: [
        { pos: 'BTN', name: 'user_test01', stack: 10000, cards: heroCards },
        { pos: 'BB', name: 'James', stack: 9500 },
      ] },
      actions: [
        { type: 'call', seat: 0, street: 0 }, { type: 'check', seat: 1, street: 0 },
        ...[1, 2, 3].flatMap(street => [1, 0].map(seat => ({ type: 'check', seat, street }))),
      ],
    },
  };
}

function picker(rows, overrides) {
  const onConfirm = vi.fn(), onClose = vi.fn();
  render(<SaveHandsDialog scan={{ rows, heroLabel: 'user_test01' }} maxHands={10000} choosing
    onConfirm={onConfirm} onClose={onClose} {...overrides}/>);
  return { onConfirm, onClose };
}

describe('Quick hand preview', () => {
  it('shows an entirely refunded big blind as a known zero', () => {
    const hand = row(1);
    hand.replay.setup.posts = [{ type: 2, seat: 1, amount: 100 }];
    hand.replay.hero = 1;
    hand.replay.actions = [{ type: 'fold', seat: 0, street: 0 }];
    hand.replay.board = [];
    hand.replay.won = { 1: 0 };
    picker([hand]);
    fireEvent.click(screen.getByLabelText('Preview hand #1'));
    expect(screen.getByText('Net result')).toHaveTextContent('$0.00');
  });

  it('shows a 7-2 bounty beside the pot and counts it in the net result', () => {
    const hand = row(1);
    hand.replay.bounty = { 0: 500, 1: -500 };
    picker([hand]);
    fireEvent.click(screen.getByLabelText('Preview hand #1'));
    expect(screen.getByText('Net result')).toHaveTextContent('+$6.00');
    expect(screen.getByText('user_test01 collected $5.00 for the 7-2 bounty')).toBeVisible();
    expect(screen.getByText('James paid $5.00 for the 7-2 bounty')).toBeVisible();
  });

  it('counts a cash-out in the net result', () => {
    const hand = row(1);
    hand.replay.won = { 1: 200 };
    hand.replay.cashOut = { 0: 150 };
    picker([hand]);
    fireEvent.click(screen.getByLabelText('Preview hand #1'));
    expect(screen.getByText('Net result')).toHaveTextContent('+$0.50');
    expect(screen.getByText('user_test01 cash-out +$1.50')).toBeVisible();
  });

  it('separates opening the hand from selecting it and shows the complete action, stacks and result', () => {
    const { onConfirm, onClose } = picker([row(85), row(86)]);
    const trigger = screen.getByLabelText('Preview hand #85');
    fireEvent.click(trigger);
    const preview = within(screen.getByRole('dialog', { name: 'Hand #85' }));
    expect(preview.getByLabelText('Close preview')).toHaveFocus();
    expect(preview.getByLabelText('Previous hand')).toBeDisabled();
    expect(preview.getByText('$95.00')).toBeVisible();
    expect(preview.getByText('user_test01 calls 0.50')).toBeVisible();
    expect(preview.getAllByText('James checks')).toHaveLength(4);
    expect(preview.getByText('+$1.00')).toBeVisible();
    expect(preview.getByText('user_test01 collected $2.00')).toBeVisible();
    expect(preview.getByText('Select hand')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(preview.getByLabelText('Close preview'), { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(screen.getByText('Add 0 replays')).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('steps across list pages and preserves scroll, original selections, and order on return', () => {
    const rows = Array.from({ length: 237 }, (_, i) => row(i + 1));
    const { onConfirm } = picker(rows, { initialSelection: [rows[149]], stored: new Map([[rows[60].id, 'existing']]) });
    const trigger = screen.getByLabelText('Preview hand #60');
    const scroller = trigger.closest('.upload-hands-scroll');
    scroller.scrollTop = 1730;
    fireEvent.click(trigger);
    fireEvent.click(screen.getByText('Select hand'));
    fireEvent.keyDown(screen.getByText('Deselect hand'), { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: 'Hand #62' })).toBeVisible();
    fireEvent.click(screen.getByText('Select hand'));
    fireEvent.click(screen.getByLabelText('Previous hand'));
    expect(screen.getByText('Deselect hand')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText('Back to list'));
    expect(trigger).toHaveFocus();
    expect(scroller.scrollTop).toBe(1730);
    expect(screen.getByText('1–60 of 236')).toBeVisible();
    fireEvent.click(screen.getByText('Add 3 replays'));
    expect(onConfirm).toHaveBeenCalledWith([rows[149], rows[59], rows[61]]);
  });

  it('explains when the entire selection is already saved and prevents duplicate writes', () => {
    const one = row(1);
    picker([one], { initialSelection: [one], stored: new Map([[one.id, true]]) });
    expect(screen.getByRole('status')).toHaveTextContent('already in your library');
    expect(screen.getByText('Select all')).toBeDisabled();
    expect(screen.getByText('Add 0 replays')).toBeDisabled();
  });

  it('keeps preview available at the cap and handles missing cards, unknown payouts and a second board', () => {
    const one = row(1), two = row(2);
    two.replay.setup.seats[0].cards = two.summary.heroCards = null;
    two.replay.won = {};
    two.replay.board2 = cards(['Th', '3s', '5c', 'Qh', '9h']);
    two.replay.board3 = cards(['Th', '3s', '5c', 'Qh', 'Jd']);
    picker([one, two], { maxHands: 1, initialSelection: [one] });
    fireEvent.click(screen.getByLabelText('Preview hand #2'));
    expect(screen.getByLabelText('Next hand')).toBeDisabled();
    expect(screen.getByText('Unknown')).toBeVisible();
    expect(screen.getByText('Net result')).toHaveTextContent('—');
    expect(screen.getByLabelText(/Second board/)).toBeVisible();
    expect(screen.getByLabelText(/Third board/)).toBeVisible();
    expect(screen.getByText('Limit reached')).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText('Close preview'), { key: 'ArrowLeft' });
    fireEvent.click(screen.getByText('Deselect hand'));
    fireEvent.click(screen.getByLabelText('Next hand'));
    fireEvent.click(screen.getByText('Select hand'));
    fireEvent.click(screen.getByLabelText('Close preview'));
    expect(screen.getByLabelText('Remove hand 2')).toBeVisible();
    expect(screen.getByText('Add 1 replay')).toBeEnabled();
  });
});
