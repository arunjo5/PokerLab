import { chooseOption } from './testDropdown.js';
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Playground from './Playground.jsx';
import { sampleSessions } from './playgroundData.js';
import { exampleReplay, riverBoard, spot } from './playgroundExample.js';
import { ReplayEngine } from './replayerEngine.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('public sample hands', () => {
  it('has distinct IDs, legal actions, a full replay per session, and balanced pots', () => {
    const ids = new Set();
    for (const { hands } of sampleSessions) {
      expect(hands[0].replay.board).toHaveLength(5);
      for (const { id, replay } of hands) {
        expect(ids.has(id)).toBe(false);
        ids.add(id);
        const { setup, actions, board, won } = replay;
        const cards = board.concat(...setup.seats.map(s => s.cards)).map(c => c.v + c.s);
        expect(new Set(cards).size).toBe(cards.length);
        const state = ReplayEngine.initState(setup);
        for (const action of actions) {
          if (action.street > state.street) {
            expect(ReplayEngine.streetComplete(state)).toBe(true);
            ReplayEngine.advanceStreet(state, board);
          }
          expect(state.nextSeat).toBe(action.seat);
          const options = ReplayEngine.legalOptions(state, setup);
          expect(options['can' + action.type[0].toUpperCase() + action.type.slice(1)]).toBe(true);
          ReplayEngine.applyAction(state, action);
        }
        expect(state.pot).toBe(Object.values(won).reduce((a, b) => a + b, 0));
        expect(ReplayEngine.streetComplete(state)).toBe(true);
      }
    }
  });
  it('the first replay reaches the same river as the solver', () => {
    const { setup, board, actions } = exampleReplay;
    const river = ReplayEngine.buildReplay(setup, actions, board).find(f => f.street === 3);
    expect(board).toEqual(riverBoard);
    expect(river.pot / setup.bb).toBe(spot.pot);
    expect(Math.min(...river.stacks) / setup.bb).toBe(spot.stack);
  });
});

const button = name => screen.getByRole('button', { name });
const tab = name => screen.getByRole('tab', { name });

describe('interactive playground', () => {
  it('solves the spot locally, updates after a change and supports GTO comparisons', async () => {
    const api = vi.fn();
    vi.stubGlobal('fetch', api);
    const view = render(<Playground />);
    await screen.findByRole('button', { name: /^KK,/ }, { timeout: 3000 });
    const gain = () => view.container.querySelector('.pg-pos').textContent;
    const initial = gain();
    fireEvent.click(button(/^KK,/));
    expect(button(/KK · All hands/)).toBeVisible();
    fireEvent.click(button('GTO'));
    expect(button('GTO')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByRole('slider', { name: 'Opponent fold rate' }), { target: { value: '15' } });
    expect(screen.getByText('75%')).toBeVisible();
    expect(button('Exploit')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(gain()).not.toBe(initial), { timeout: 3000 });
    expect(api).not.toHaveBeenCalled();
  });
  it('inspects a second session then opens its selected hand without account calls', () => {
    const api = vi.fn();
    vi.stubGlobal('fetch', api);
    render(<Playground initialTab="stats" />);
    chooseOption(screen.getByRole('combobox', { name: 'Sample session' }), '1');
    fireEvent.change(screen.getByRole('slider', { name: 'Inspect sample hand' }), { target: { value: '0' } });
    const number = sampleSessions[1].hands[0].number;
    fireEvent.click(button('Replay hand #' + number));
    expect(tab('Hand replayer')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Hand #' + number)).toBeVisible();
    fireEvent.click(button('Wednesday heads-up'));
    expect(screen.getByRole('combobox')).toHaveValue('1');
    fireEvent.click(button('Reset demo'));
    expect(screen.getByRole('combobox')).toHaveValue('0');
    expect(api).not.toHaveBeenCalled();
  });
  it('seeks to streets, plays, pauses, and shows the result', () => {
    vi.useFakeTimers();
    render(<Playground initialTab="replay" />);
    const scrubber = screen.getByRole('slider', { name: 'Hand timeline' });
    fireEvent.click(button('Preflop'));
    expect(scrubber).toHaveValue('0');
    fireEvent.click(button('Play hand'));
    vi.advanceTimersByTime(1100);
    fireEvent.click(button('Pause hand'));
    expect(scrubber).toHaveValue('1');
    fireEvent.click(button('River'));
    expect(scrubber).toHaveAttribute('aria-valuetext', 'River dealt');
    fireEvent.click(button('Last action'));
    expect(screen.getByText('Hero wins')).toBeVisible();
  });
});
