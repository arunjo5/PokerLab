import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { HistoryDrawer } from './HistoryDrawer.jsx';

const c = (s) => ({ v: s[0], s: s[1] });

const item = (over = {}) => ({
  id: 'h1', ts: Date.now() - 30_000, name: 'a hand', isReplay: false, replay: null,
  scenario: 'enc', playerCount: 2, boardLen: 3,
  boardPreview: [c('As'), c('Kh'), c('Td')],
  heroCards: [c('As'), c('Kh')], heroLabel: null, heroName: 'Ann',
  heroEquity: 55.46, topName: 'Ann', topEquity: 55.46, starred: false, ...over,
});

// a populated Links tab, so the third tab is around to click
const withLinks = () => ({
  links: [{
    code: 'AbCdEf12', kind: 'scenario', name: 'Turn probe',
    createdAt: new Date(Date.now() - 2 * 3600_000).toISOString(), views: 3,
  }],
  linksLoading: false,
  linkUrl: (code) => `https://pokerlab.test/s/${code}`,
  onOpenLink: vi.fn(), onDeleteLink: vi.fn(), onRenameLink: vi.fn(),
});

const baseProps = () => ({
  open: true, onClose: vi.fn(), history: [], loading: false, error: null,
  onLoad: vi.fn(), onToggleFavorite: vi.fn(), onDelete: vi.fn(), onClear: vi.fn(),
  user: { name: 'user_test01', email: 'a@b.c' },
  hasMore: false, loadingMore: false, onLoadMore: vi.fn(), onNeedStarred: vi.fn(),
});

function renderDrawer(over = {}) {
  const props = { ...baseProps(), ...over };
  const utils = render(<HistoryDrawer {...props} />);
  return { ...utils, props };
}

const tabFor = (label) => screen.getByText(label).closest('button');
const capNote = () => screen.queryByText(/Replays and favorites stay/);
const more = () => document.querySelector('.drawer-more');

describe('HistoryDrawer cap note', () => {
  it('names the plan cap, and falls back to 500 without one', () => {
    const { rerender, props } = renderDrawer({ cap: 25 });
    expect(capNote()).toHaveTextContent('Up to 25 hands. Replays and favorites stay.');
    rerender(<HistoryDrawer {...props} cap={5000} />);
    expect(capNote()).toHaveTextContent('Up to 5,000 hands. Replays and favorites stay.');
    rerender(<HistoryDrawer {...props} cap={undefined} />);
    expect(capNote()).toHaveTextContent('Up to 500 hands. Replays and favorites stay.');
  });

  it('hides the note when signed out, whatever the cap says', () => {
    renderDrawer({ cap: 25, user: null });
    expect(capNote()).toBeNull();
  });
});

describe('HistoryDrawer Load more', () => {
  it('stays hidden without hasMore and appears after the rows with it', () => {
    const { rerender, props } = renderDrawer({ history: [item()] });
    expect(more()).toBeNull();
    rerender(<HistoryDrawer {...props} history={[item()]} hasMore />);
    expect(more()).toHaveTextContent('Load more');
    const kids = [...document.querySelector('.drawer-body').children];
    expect(kids.at(-1)).toBe(more());
    expect(kids.at(-2)).toHaveClass('hist-row');
  });

  it('calls onLoadMore on click', () => {
    const { props } = renderDrawer({ history: [item()], hasMore: true });
    fireEvent.click(more());
    expect(props.onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('shows the next page in the library without a second press', () => {
    const rows = n => Array.from({ length: n }, (_, i) => item({ id: 'h' + i, name: 'spot ' + i }));
    const { rerender, props } = renderDrawer({ inline: true, cap: 500, history: rows(60), hasMore: true });
    fireEvent.click(more());
    expect(props.onLoadMore).toHaveBeenCalledWith();
    rerender(<HistoryDrawer {...props} history={rows(120)} />);
    expect(document.querySelectorAll('.hist-row')).toHaveLength(120);
    expect(more()).toHaveTextContent('Load more');
  });

  it('swaps to a disabled Loading… while a page is in flight', () => {
    const { props } = renderDrawer({ history: [item()], hasMore: true, loadingMore: true });
    expect(more()).toHaveTextContent('Loading…');
    expect(more()).toBeDisabled();
    fireEvent.click(more());
    expect(props.onLoadMore).not.toHaveBeenCalled();
  });

  it('stays when every loaded hand was deleted but more are saved', () => {
    renderDrawer({ hasMore: true });
    expect(more()).toHaveTextContent('Load more');
    expect(screen.queryByText('No saved hands yet')).toBeNull();
  });

  it('is an All-tab affordance only', () => {
    const { rerender, props } = renderDrawer({
      history: [item({ id: 'a', name: 'one', starred: true })],
      hasMore: true,
      ...withLinks(),
    });
    expect(more()).not.toBeNull();
    fireEvent.click(tabFor('Starred'));
    expect(more()).toBeNull();
    fireEvent.click(tabFor('Links'));
    expect(more()).toBeNull();
    fireEvent.click(tabFor('All'));
    expect(more()).not.toBeNull();
    // and the loading / error branches never reach the rows
    rerender(<HistoryDrawer {...props} history={[item()]} hasMore loading />);
    expect(more()).toBeNull();
    rerender(<HistoryDrawer {...props} history={[item()]} hasMore error="HTTP 500" />);
    expect(more()).toBeNull();
  });
});

describe('HistoryDrawer onNeedStarred', () => {
  it('fires on every Starred click and on no other tab', () => {
    const { props } = renderDrawer({ history: [item()], ...withLinks() });
    fireEvent.click(tabFor('All'));
    fireEvent.click(tabFor('Links'));
    expect(props.onNeedStarred).not.toHaveBeenCalled();
    fireEvent.click(tabFor('Starred'));
    expect(props.onNeedStarred).toHaveBeenCalledTimes(1);
    fireEvent.click(tabFor('All'));
    fireEvent.click(tabFor('Starred'));
    expect(props.onNeedStarred).toHaveBeenCalledTimes(2);
  });

  it('still switches tabs when the handler is not wired', () => {
    renderDrawer({
      history: [item({ id: 'a', name: 'one' }), item({ id: 'b', name: 'two', starred: true })],
      onNeedStarred: undefined,
    });
    fireEvent.click(tabFor('Starred'));
    expect(screen.getByText('two')).toBeInTheDocument();
    expect(screen.queryByText('one')).toBeNull();
  });

  it('keeps the starred count in the tab as merged favorites arrive', () => {
    const { rerender, props } = renderDrawer({ history: [item({ id: 'a', name: 'one' })], hasMore: true });
    fireEvent.click(tabFor('Starred'));
    expect(within(tabFor('Starred')).getByText('0')).toBeInTheDocument();
    rerender(<HistoryDrawer {...props} hasMore history={[
      item({ id: 'a', name: 'one' }),
      item({ id: 'z', name: 'old fave', starred: true }),
    ]} />);
    expect(within(tabFor('Starred')).getByText('1')).toBeInTheDocument();
    expect(within(tabFor('All')).getByText('2')).toBeInTheDocument();
  });
});

describe('HistoryDrawer counts', () => {
  it('counts every saved hand, not only the loaded page, and leaves out a partial starred count', () => {
    const history = Array.from({ length: 60 }, (_, i) => item({ id: 'h' + i, name: 'hand ' + i, starred: i < 3 }));
    const { rerender, props } = renderDrawer({ history, hasMore: true, saved: 1162, cap: 10000 });
    expect(screen.getByText(/Signed in as/)).toHaveTextContent('Signed in as user_test01 · 1,162 hands');
    expect(tabFor('All')).toHaveTextContent(/^All1,162$/);
    expect(tabFor('Starred')).toHaveTextContent(/^Starred$/);
    rerender(<HistoryDrawer {...props} hasMore={false} saved={60} />);
    expect(screen.getByText(/Signed in as/)).toHaveTextContent('Signed in as user_test01 · 60 hands');
    expect(tabFor('Starred')).toHaveTextContent(/^Starred3$/);
    rerender(<HistoryDrawer {...props} history={[item()]} hasMore={false} saved={1} />);
    expect(screen.getByText(/Signed in as/)).toHaveTextContent(/· 1 hand$/);
  });
});
