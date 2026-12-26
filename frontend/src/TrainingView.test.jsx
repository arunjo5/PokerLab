import { chooseOption } from './testDropdown.js';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { validOperation } from '../../backend/src/lib/training.ts';
import TrainingView from './TrainingView.jsx';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';
import { defaults, modes } from './training.js';
import { makeDrill } from './trainingCatalog.js';

const ok = data => ({ ok: true, status: 200, json: async () => data });
const failure = (error, code) => ({ ok: false, status: 400, json: async () => ({ error, code }) });
const button = name => screen.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const field = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const ready = () => screen.findByRole('button', { name: 'Start training' });
const answer = value => { field('Answer in percent', value); click('Submit answer'); };
const rows = Array.from({ length: 5 }, (_, i) => ({ id: 'hand-' + i, name: 'Hand #' + i, replay: { ...exampleReplay, hero: 0 } }));
function fixture({ pro = true, remaining = 10, before } = {}) {
  const data = { history: [], bank: [], plan: pro ? 'pro' : 'free', remaining: pro ? null : remaining };
  const writes = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    if (url === '/api/auth/session') return ok({ user: { id: 'alice', name: 'Alice' } });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/billing/status') return ok({ plan: data.plan, saved: 5, saveCap: pro ? 5000 : 25 });
    if (url.startsWith('/api/searches?')) return ok({ searches: [] });
    if (url === '/api/stats/review?sessions=1') return ok({ sessions: [{ id: 'fri', label: 'Friday', hands: rows.length }] });
    if (url.startsWith('/api/stats/review?session=')) return ok({ hands: rows, previewLimit: pro ? null : 5 });
    if (url.startsWith('/api/searches/')) return ok({ search: rows[0] });
    if (url !== '/api/training') return failure('Unexpected request');
    if (!opts.body) return ok({ ...data });
    const op = JSON.parse(opts.body);
    writes.push(op);
    if (!validOperation(op)) return failure('Invalid shape');
    const response = before?.(op, writes);
    if (response) return response;
    if (op.op === 'start' && !pro && op.mode !== 'personal') data.remaining -= op.count;
    if (op.op === 'remove') data.bank = data.bank.filter(i => i.key !== op.key);
    if (op.op === 'finish') {
      data.history = [op.summary, ...data.history];
      for (const { item, key } of op.changes) data.bank = [item, ...data.bank.filter(i => i.key !== key)];
    }
    return ok({ remaining: data.remaining, plan: data.plan });
  }));
  return { writes, data };
}

function Mount({ initial = {}, isPro = true, ...props }) {
  const [workspace, update] = useState(initial);
  return <TrainingView account="alice" isPro={isPro} workspace={workspace} update={update} {...props}/>;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

describe('Training workspace', () => {
  it('previews all modes without reserving, and validates custom settings before starting', async () => {
    const { writes } = fixture();
    render(<Mount/>);
    await ready();
    const group = within(screen.getByRole('group', { name: 'Training modes' }));
    for (const { name } of Object.values(modes)) {
      fireEvent.click(group.getByText(name));
      expect(screen.getByRole('heading', { name })).toBeVisible();
      expect(screen.getByLabelText(/Your cards/)).toBeInTheDocument();
    }
    click('Customize');
    field(/Stack \(bb\)/, '0');
    expect(button('Start training')).toBeDisabled();
    expect(writes).toEqual([]);
    field(/Stack \(bb\)/, '50');
    chooseOption(screen.getByLabelText('Opponent'), 'custom');
    field('Fold to bet', '60');
    expect(screen.getByText(/Calls 30%/)).toBeVisible();
    click('Start training');
    await screen.findByText('Submit answer');
    expect(writes[0]).toMatchObject({ op: 'start', mode: 'exploit', count: 5, custom: true });
    expect(screen.getByText(/Folds 60%/)).toBeInTheDocument();
  });

  it('keeps feedback hidden to the end and uses first answers through retries and scheduled practice', async () => {
    const { writes, data } = fixture();
    render(<Mount/>);
    await ready();
    click(/Pot odds/);
    field('Number of hands', '2');
    chooseOption(screen.getByLabelText('Feedback'), 'end');
    click('Start training');
    await screen.findByText('Submit answer');
    // A typed fractional percentage must submit even when the slider is on a whole tick.
    const target = index => Math.floor(makeDrill('odds', defaults('odds'), writes[0].id, index).solution.value) + .5;
    expect(button('Submit answer')).toBeDisabled();
    answer('99');
    expect(screen.queryByText('Your answer')).not.toBeInTheDocument();
    expect(screen.getByText('2 / 2')).toBeVisible();
    answer(target(1));
    expect(screen.getByText('99%')).toBeVisible();
    click('Retry');
    answer(target(0));
    expect(screen.getByText('Correct')).toBeVisible();
    click('Back to first answer');
    expect(screen.getByText('99%')).toBeVisible();
    click('Next answer');
    click('Previous answer');
    click('Next answer');
    click('View report');
    await screen.findByText('Session report');
    expect(data.history[0]).toMatchObject({ graded: 2, count: 2, correct: 1 });
    expect(data.bank).toHaveLength(1);
    expect(data.bank[0]).toMatchObject({ stage: 0, reason: 'incorrect' });
    click('Practice mistakes');
    await waitFor(() => expect(button('Practice mistakes')).toBeEnabled());
    click('Practice mistakes');
    await screen.findByText('Submit answer');
    answer(target(0));
    click('View report');
    await screen.findByText('Session report');
    expect(data.history[0]).toMatchObject({ mode: 'mistakes', correct: 1 });
    expect(data.bank[0].stage).toBe(1);
    click('Back to training');
    click('History');
    await screen.findByText(/Accuracy over your last 2 graded sessions/);
    click(/Mistake bank/);
    click(/Remove Pot odds/);
    click('Remove');
    await screen.findByText(/Your first saved spot/);
    expect(data.bank).toEqual([]);
  });

  it('restricts Free options, counting exercises separately from practice with saved hands', async () => {
    const { writes } = fixture({ pro: false, remaining: 2 });
    const navigate = vi.fn();
    render(<Mount isPro={false} navigate={navigate}/>);
    await ready();
    expect(screen.queryByText('Customize')).toBeNull();
    expect(screen.getByLabelText('Number of hands')).toHaveValue(2);
    click(/River decisions/);
    expect(screen.getByLabelText('Number of hands')).toHaveValue(1);
    click(/Bet sizing/);
    click('See Pro');
    expect(navigate).toHaveBeenCalledWith('plans');
    click(/Pot odds/);
    click('Start training');
    await screen.findByText('Submit answer');
    click('End session');
    click('Leave session');
    expect(screen.getByText(/used today’s 20/)).toBeVisible();
    click(/Practice your hands/);
    await screen.findByText('5 hands available');
    click('Start practice');
    await screen.findByText('Submit answer');
    expect(writes[1]).toMatchObject({ op: 'start', mode: 'personal', count: 5, custom: false });
    expect(screen.queryByText('As played')).toBeNull();
    expect(screen.getByLabelText(/cards hidden/)).toBeVisible();
    click('Call');
    click('Submit answer');
    expect(screen.getByText('As played')).toBeVisible();
    expect(screen.queryByText('Estimated river EV')).toBeNull();
  });

  it('reserves once across a network retry and handles expired time without awarding a score', async () => {
    const { writes } = fixture({ before: (_, calls) => calls.length === 1 ? failure('Try later') : null });
    render(<Mount/>);
    await ready();
    click(/Pot odds/);
    chooseOption(screen.getByLabelText('Time per hand'), '10');
    field('Number of hands', '1');
    click('Start training');
    await screen.findByText('Try later');
    click('Try again');
    await screen.findByText('Submit answer');
    expect(writes[1]).toEqual(writes[0]);
    const time = Date.now() + 11000;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(time);
    try { await waitFor(() => expect(screen.getByRole('heading', { name: 'Time expired' })).toBeVisible()); }
    finally { spy.mockRestore(); }
    click('View report');
    await screen.findByText('Session report');
    expect(writes[2].summary).toMatchObject({ count: 1, graded: 0, ms: 10000 });
    expect(writes[2].changes[0].item.reason).toBe('unsure');
  });

  it('keeps unsaved imports in the tab through practice, report and mistake review', async () => {
    const { writes } = fixture({ pro: false });
    const temporary = { session: { id: 'current-temp' }, scan: { rows, report: screenSession(rows) }, stored: new Map() };
    render(<Mount initial={{ page: 'personal' }} temporary={temporary} isPro={false}/>);
    await screen.findByText('5 hands available');
    field('Number of hands', '1');
    click('Start practice');
    await screen.findByText('Submit answer');
    click('Raise');
    field('Bet size in big blinds', '999');
    expect(button('Submit answer')).toBeDisabled();
    field('Bet size in big blinds', '30');
    click('Bookmark');
    click('Submit answer');
    expect(screen.getByText('Raise to 30 bb')).toBeVisible();
    click('View report');
    await screen.findByText('Session report');
    expect(writes[1].changes).toEqual([]);
    expect(JSON.stringify(writes)).not.toMatch(/current-temp|cards|replay/);
    click('Practice mistakes');
    expect(screen.getByText(/This tab only/)).toBeVisible();
    click('Practice mistakes');
    expect(await screen.findByLabelText(/cards hidden/)).toBeVisible();
  });

  it('can save the report if a bookmarked hand is deleted during a session', async () => {
    const { writes } = fixture({ pro: false, before: op => op.changes?.length ? failure('Missing hand', 'hand_unavailable') : null });
    render(<Mount initial={{ page: 'personal', source: { rows: screenSession(rows).ranked, session: 'fri' } }} isPro={false}/>);
    await screen.findByText('Start practice');
    field('Number of hands', '1');
    click('Start practice');
    await screen.findByText('Submit answer');
    click('Fold');
    click('Unsure');
    click('Submit answer');
    click('View report');
    await screen.findByText('Missing hand');
    click('Save report without hand links');
    await screen.findByText('Session report');
    expect(writes[2].changes).toEqual([]);
    expect(writes[2].id).toBe(writes[1].id);
  });

  it('routes a review into training and retains the active question between tools', async () => {
    fixture();
    vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
    window.history.replaceState(null, '', '/analytics/review');
    render(<AuthProvider><App/></AuthProvider>);
    fireEvent.click(await screen.findByText('Practice session'));
    await screen.findByText('Start practice');
    expect(window.location.pathname).toBe('/training');
    click('Start practice');
    await screen.findByText('Submit answer');
    click('Calculator');
    expect(window.location.pathname).toBe('/calculator');
    click('Training');
    await screen.findByText('Submit answer');
    expect(screen.getByText('1 / 5')).toBeVisible();
  });

  it('starts at the selected street instead of revealing a later action', async () => {
    fixture({ pro: false });
    vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
    window.history.replaceState(null, '', '/analytics/review');
    render(<AuthProvider><App/></AuthProvider>);
    const actions = await screen.findByRole('group', { name: 'Decisions' });
    fireEvent.click(within(actions).getByRole('button', { name: /^Flop/i }));
    click('Practice decision');
    await screen.findByText('1 hand available');
    click('Start practice');
    await screen.findByText('Submit answer');
    expect(screen.getByLabelText(/^Board /).getAttribute('aria-label').split(' ')).toHaveLength(4);
    expect(screen.queryByText('As played')).toBeNull();
    expect(screen.queryByText(/River ·/)).toBeNull();
    click('Check');
    click('Submit answer');
    expect(screen.getByText('Bet 2 bb')).toBeVisible();
  });
});
