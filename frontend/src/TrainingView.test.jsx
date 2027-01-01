import { chooseOption } from './testDropdown.js';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { validOperation } from '../../backend/src/lib/training.ts';
import TrainingView from './TrainingView.jsx';
import App from './App.jsx';
import { AuthProvider } from './AuthContext.jsx';
import { PickerDialog } from './Pickers.jsx';
import { exampleReplay } from './playgroundExample.js';
import { screenSession } from './reviewSession.js';
import { defaults, modes } from './training.js';
import { makeDrill } from './trainingCatalog.js';
import { makeSet } from './trainingDrills.js';
import { keepPractice, keptPractice } from './navigation.js';
import TrainingExercise from './TrainingExercise.jsx';

const ok = data => ({ ok: true, status: 200, json: async () => data });
const failure = (error, code) => ({ ok: false, status: 400, json: async () => ({ error, code }) });
const button = name => screen.getByRole('button', { name });
const click = name => fireEvent.click(button(name));
const field = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const ready = () => screen.findByRole('button', { name: 'Start training' });
const answer = value => { field('Answer in percent', value); click('Submit answer'); };
const rows = Array.from({ length: 5 }, (_, i) => ({ id: 'hand-' + i, name: 'Hand #' + i, replay: { ...exampleReplay, hero: 0 } }));
function fixture({ pro = true, remaining = 10, bank = [], before, read, ...fields } = {}) {
  const data = { history: [], bank, plan: pro ? 'pro' : 'free', remaining: pro ? null : remaining, ...fields };
  const writes = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const special = !opts.body && await read?.(url);
    if (special) return special;
    if (url === '/api/auth/session') return ok({ user: { id: 'alice', name: 'Alice' } });
    if (url === '/api/auth/providers') return ok({});
    if (url === '/api/billing/status') return ok({ plan: data.plan, saved: 5, saveCap: pro ? 5000 : 25 });
    if (url.startsWith('/api/searches?')) return ok({ searches: [] });
    if (url === '/api/sessions?list=1') return ok({ sessions: [{ id: 'fri', label: 'Friday', hands: rows.length }] });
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
function open(path = '/training', Wrapper = 'div') {
  window.history.replaceState(null, '', path);
  return render(<Wrapper><AuthProvider><App/></AuthProvider></Wrapper>);
}
// On a real connection the page is mounted before its training data arrives.
const late = url => url === '/api/training' && new Promise(resolve => setTimeout(resolve, 50));
const lost = () => Promise.reject(new TypeError('Failed to fetch'));
const never = () => new Promise(() => {});
const spot = (mode, index, fields) => ({
  ...makeSet(mode, defaults(mode), index + 1, 's')[index], title: modes[mode].name, stage: 0, reason: 'incorrect', due: '2026-01-01T00:00:00.000Z', ...fields,
});
const personalSpot = handId => ({
  mode: 'personal', key: 'hand:' + handId, title: 'Hand ' + handId, stage: 0, reason: 'unsure', due: '2026-01-01T00:00:00.000Z',
  ref: { handId, hero: 0, frame: screenSession(rows).ranked[0].best.frame },
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

describe('Training workspace', () => {
  it('waits out the read limit while loading the full history for Progress', async () => {
    fixture();
    const answer = fetch.getMockImplementation();
    const limited = { ok: false, status: 429, headers: new Headers({ 'Retry-After': '1' }), json: async () => ({ error: 'Too many requests' }) };
    let asked = 0;
    fetch.mockImplementation(async (url, opts) => {
      if (url === '/api/training?cursor=next') return asked++ ? ok({ history: [], bank: [], plan: 'pro', remaining: null, nextCursor: null }) : limited;
      if (url === '/api/training' && !opts?.body) return ok({ history: [], bank: [], plan: 'pro', remaining: null, nextCursor: 'next' });
      return answer(url, opts);
    });
    render(<Mount initial={{ page: 'progress' }}/>);
    await waitFor(() => expect(asked).toBe(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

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

  it('moves the keyboard focus to each question, verdict and report', async () => {
    fixture();
    render(<Mount/>);
    await ready();
    click(/Board texture/);
    field('Number of hands', '2');
    click('Start training');
    const focused = selector => waitFor(() => expect(document.querySelector(selector)).toHaveFocus());
    const choose = () => fireEvent.click(within(screen.getByRole('group', { name: 'Your decision' })).getAllByRole('button')[0]);
    await focused('.tr-question h2');
    choose();
    click('Submit answer');
    await focused('.tr-feedback h2');
    click('Retry');
    await focused('.tr-question h2');
    click('Back to first answer');
    await focused('.tr-feedback h2');
    click('Next hand');
    await focused('.tr-question h2');
    choose();
    click('Submit answer');
    click('View report');
    expect(await screen.findByRole('heading', { name: 'Session report' })).toHaveFocus();
  });

  it('leaves the focus in an open dialog when the time runs out and when the report arrives', async () => {
    fixture();
    const page = open => <><Mount/>{open && <PickerDialog label="Hand history" onClose={() => {}}/>}</>;
    const { rerender } = render(page(false));
    await ready();
    field('Number of hands', '1');
    chooseOption(screen.getByLabelText('Time per hand'), '10');
    click('Start training');
    await screen.findByText('Submit answer');
    rerender(page(true));
    const dialog = screen.getByRole('dialog', { name: 'Hand history' });
    expect(dialog).toHaveFocus();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11000);
    try { await screen.findByRole('heading', { name: 'Time expired' }); }
    finally { spy.mockRestore(); }
    expect(dialog).toHaveFocus();
    click('View report');
    await screen.findByRole('heading', { name: 'Session report' });
    expect(dialog).toHaveFocus();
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

  it('continues a running set after a reload, but not for another account or with unsaved hands', async () => {
    const { writes } = fixture({ pro: false });
    const { unmount } = open();
    await ready();
    click(/Pot odds/);
    field('Number of hands', '3');
    click('Start training');
    await screen.findByText('Submit answer');
    answer('99');
    click('Next hand');
    answer('99');
    click('Next hand');
    unmount();
    const { run } = keptPractice('alice');
    expect(run.records).toHaveLength(2);
    expect(keptPractice('bob')).toBeNull();
    open();
    await screen.findByText('Submit answer');
    expect(screen.getByText('3 / 3')).toBeVisible();
    answer('99');
    click('View report');
    await screen.findByText('Session report');
    expect(writes.map(op => op.op)).toEqual(['start', 'finish']);
    expect(writes[1]).toMatchObject({ id: writes[0].id, summary: { count: 3, graded: 3, correct: 0 }, changes: { length: 3 } });
    expect(keptPractice('alice')).toBeNull();
    keepPractice('alice', { run });
    keepPractice('alice', { run: { ...run, entries: [{ local: true }] } });
    expect(sessionStorage).toHaveLength(0);
  });

  it('drops a stored set that cannot be shown, so that the next reload works', async () => {
    fixture({ pro: false, read: late });
    keepPractice('alice', { run: { id: 'old', mode: 'odds', index: 0, phase: 'feedback', entries: [{ key: 'a' }], records: [{ drill: {} }] } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { unmount } = open();
      await screen.findByText(/This page didn’t load/);
      unmount();
      open();
      await ready();
    } finally { log.mockRestore(); }
  });

  it.each([
    ['another page', never],
    ['a reload', lost],
  ])('continues a start that was interrupted by %s, without a second charge', async (name, response) => {
    const { writes } = fixture({ pro: false, read: late, before: (_, calls) => calls.length === 1 && response() });
    const { unmount } = open();
    await ready();
    click(/Pot odds/);
    click('Start training');
    if (response === lost) {
      await screen.findByText('Network error');
      unmount();
      open();
    } else {
      await waitFor(() => expect(writes).toHaveLength(1));
      click('Calculator');
      click('Training');
    }
    await screen.findByText('1 / 5');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  });

  it('sends an unanswered start again under its ID when the same button is pressed', async () => {
    const { writes } = fixture({ pro: false, before: (_, calls) => calls.length < 3 && lost() });
    render(<Mount isPro={false}/>);
    await ready();
    click(/Pot odds/);
    for (const sent of [1, 2, 3]) {
      await waitFor(() => expect(button('Start training')).toBeEnabled());
      click('Start training');
      await waitFor(() => expect(writes).toHaveLength(sent));
    }
    await screen.findByText('1 / 5');
    expect(writes).toEqual([writes[0], writes[0], writes[0]]);
    click('End session');
    click('Leave session');
    click('Start training');
    await screen.findByText('1 / 5');
    expect(writes[3].id).not.toBe(writes[0].id);
  });

  it('uses a new ID for other settings and after a refusal', async () => {
    const { writes } = fixture({ pro: false, before: (_, calls) => calls.length === 1 ? lost() :
      calls.length === 2 && failure('Choose fewer exercises.', 'daily_limit') });
    render(<Mount isPro={false}/>);
    await ready();
    click('Start training');
    await screen.findByText('Network error');
    field('Number of hands', '3');
    click('Start training');
    await screen.findByText('Choose fewer exercises.');
    await waitFor(() => expect(button('Start training')).toBeEnabled());
    click('Start training');
    await screen.findByText('1 / 3');
    expect(new Set(writes.map(op => op.id)).size).toBe(3);
  });

  it('does not continue an old start over practice that was chosen elsewhere since', async () => {
    const { writes } = fixture();
    const starting = { id: 'old', mode: 'odds', count: 1, custom: false, entries: makeSet('odds', defaults('odds'), 1, 'old') };
    render(<Mount initial={{ page: 'personal', starting, source: { rows: screenSession(rows).ranked, session: 'fri' } }}/>);
    await screen.findByText('Start practice');
    click('History');
    await screen.findByText(/Finish your first session/);
    expect(writes).toEqual([]);
  });

  it.each([['never arrives', never], ['fails', lost]])('returns to the report when the answer to Finish now %s', async (name, response) => {
    let finishes = 0;
    const { writes } = fixture({ pro: false, before: op => op.op === 'finish' && !finishes++ && response() });
    open();
    await ready();
    click(/Pot odds/);
    click('Start training');
    await screen.findByText('Submit answer');
    answer('99');
    click('End session');
    click('Finish now');
    await waitFor(() => expect(writes).toHaveLength(2));
    if (response === lost) await screen.findByText('Network error');
    click('Calculator');
    click('Training');
    await screen.findByText('Session report');
    expect(writes.map(op => op.op)).toEqual(['start', 'finish', 'finish']);
    expect(writes[2]).toMatchObject({ id: writes[1].id, summary: { count: 1 } });
  });

  it('estimates river answers whose feedback was never opened, once', async () => {
    const { data } = fixture({ before: (op, calls) => op.op === 'finish' && calls.length === 2 && failure('Try later') });
    let solves = 0;
    vi.stubGlobal('Worker', class {
      terminate() {}
      postMessage() {
        solves++;
        this.onmessage({ data: { type: 'done', result: { actionValues: [{ played: true, ev: 0 }, { played: false, ev: 4 }] } } });
      }
    });
    // None of the three drills with this ID is a close call.
    vi.stubGlobal('crypto', { randomUUID: () => 'gaps' });
    render(<Mount/>);
    await ready();
    click(/River decisions/);
    field('Number of hands', '3');
    chooseOption(screen.getByLabelText('Feedback'), 'end');
    click('Start training');
    for (let i = 0; i < 3; i++) {
      await screen.findByText(i + 1 + ' / 3');
      const { options, solution } = makeDrill('river', defaults('river'), 'gaps', i);
      expect(solution.close).toBeUndefined();
      click(options.find(o => o.value !== solution.value).label);
      click('Submit answer');
    }
    click('End session');
    click('Finish now');
    await screen.findByText('Try later');
    click('Try again');
    await screen.findByText('Session report');
    expect(data.history[0]).toMatchObject({ count: 3, solved: 3, evLoss: 12 });
    expect(data.bank.map(item => item.reason)).toEqual(['ev', 'ev', 'ev']);
    expect(solves).toBe(3);
  });

  it('skips spots that cannot be rebuilt or whose hand was deleted', async () => {
    const config = { ...defaults('odds'), street: 'preflop' };
    const { writes, data } = fixture({
      bank: [spot('odds', 0, { ref: { seed: 's', index: 0, config } }), spot('odds', 1), personalSpot('gone'), personalSpot('kept')],
      read: url => url === '/api/searches/gone' && { ok: false, status: 404, json: async () => ({ error: 'Not found' }) },
    });
    render(<Mount initial={{ page: 'bank' }}/>);
    await waitFor(() => expect(button('Practice mistakes')).toBeEnabled());
    click('Practice mistakes');
    await screen.findByText('1 / 2');
    expect(writes).toMatchObject([{ op: 'start', mode: 'mistakes', count: 2 }]);
    click('End session');
    click('Leave session');
    data.bank = data.bank.map(item => item.key === 'hand:gone' ? { ...item, archived: true } : item);
    click(/Mistake bank/);
    fireEvent.click(within(screen.getByText('Hand gone').closest('li')).getByText('Practice'));
    await screen.findByText('Replay archived');
    expect(screen.getByText(/couldn’t be reconstructed/)).toBeVisible();
    expect(writes).toHaveLength(1);
  });

  it('waits for the read limit while it loads the hands of a review set', async () => {
    let reads = 0;
    const { writes } = fixture({
      bank: [personalSpot('a')],
      read: url => url === '/api/searches/a' && !reads++ &&
        { ok: false, status: 429, headers: new Headers({ 'Retry-After': '1' }), json: async () => ({ error: 'Too many requests' }) },
    });
    render(<Mount initial={{ page: 'bank' }}/>);
    await waitFor(() => expect(button('Practice mistakes')).toBeEnabled());
    click('Practice mistakes');
    expect(await screen.findByText('Too many requests. Continuing in 1 second…')).toBeVisible();
    await screen.findByText('Submit answer', {}, { timeout: 3000 });
    expect(reads).toBe(2);
    expect(writes).toHaveLength(1);
  });

  it('shows the real size of a bank that is not loaded completely', async () => {
    const { data } = fixture({ saved: 1203, nextCursor: 'next', bank: [spot('odds', 0), spot('odds', 1)] });
    const { unmount } = render(<Mount initial={{ page: 'bank' }}/>);
    expect(await screen.findByText('2+ due · 1,203 saved')).toBeVisible();
    expect(button(/^Mistake bank/)).toHaveTextContent('1,203');
    chooseOption(screen.getByLabelText('Filter mistakes'), 'unsure');
    expect(screen.getByText(/No loaded hands match this filter/)).toBeVisible();
    unmount();
    data.bank[1].due = '2099-01-01T00:00:00.000Z';
    render(<Mount initial={{ page: 'bank' }}/>);
    expect(await screen.findByText('1 due · 1,203 saved')).toBeVisible();
  });

  it('tells a former Pro player that new spots were left out', async () => {
    fixture({ pro: false, before: op => op.op === 'finish' && ok({ plan: 'free', remaining: 8, skipped: 2 }) });
    render(<Mount isPro={false}/>);
    await ready();
    click(/Pot odds/);
    field('Number of hands', '2');
    click('Start training');
    await screen.findByText('Submit answer');
    answer('99');
    click('Next hand');
    answer('99');
    click('View report');
    expect(await screen.findByText(/Couldn’t add 2 new spots to your mistake bank/)).toBeVisible();
    click('Open mistake bank');
    expect(await screen.findByRole('heading', { name: 'Mistake bank' })).toBeVisible();
  });

  it('offers a new session when every due spot needs Pro', async () => {
    const { writes } = fixture({ pro: false, bank: [spot('sizing', 0)] });
    render(<Mount isPro={false}/>);
    await ready();
    click(/Pot odds/);
    field('Number of hands', '1');
    click('Start training');
    await screen.findByText('Submit answer');
    answer(String(makeDrill('odds', defaults('odds'), writes[0].id, 0).solution.value));
    click('View report');
    await screen.findByText('Session report');
    expect(button('New session')).toBeVisible();
  });

  it('follows the plan of the server and refreshes the plan of the app', async () => {
    const { data } = fixture({ pro: false });
    open('/calculator');
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    expect(await screen.findByText(/Free plan/)).toBeVisible();
    Object.assign(data, { plan: 'pro', remaining: null });
    click('Training');
    expect(await screen.findByRole('heading', { name: 'Today’s practice' })).toBeVisible();
    expect(screen.queryByText(/left today/)).toBeNull();
    click('Alice');
    expect(await screen.findByText(/Pro plan/)).toBeVisible();
  });

  it('shows Pro even if the plan of the app cannot be refreshed', async () => {
    fixture();
    const refreshPlan = vi.fn();
    render(<Mount isPro={false} refreshPlan={refreshPlan}/>);
    expect(await screen.findByRole('heading', { name: 'Today’s practice' })).toBeVisible();
    expect(refreshPlan).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['2 seconds ahead', 2000, 0], ['10 minutes behind', -600000, 0], ['asleep over midnight', 0, 8 * 3600000],
  ])('renews the Free allowance at midnight on the server with a device %s', async (name, ahead, asleep) => {
    vi.useFakeTimers();
    const midnight = Date.parse('2026-12-29T00:00:00.000Z');
    vi.setSystemTime(midnight - 60000 + ahead);
    const server = () => Date.now() - ahead;
    fixture({ pro: false, read: url => url === '/api/training' && ok({
      plan: 'free', history: [], bank: [], remaining: server() < midnight ? 0 : 20, resetIn: 86400000 - server() % 86400000,
    }) });
    render(<Mount isPro={false}/>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('0 of 20 left today')).toBeVisible();
    // Timers stand still during sleep.
    vi.setSystemTime(Date.now() + asleep);
    await act(() => vi.advanceTimersByTimeAsync(asleep ? 30000 : 120000));
    expect(screen.getByText('20 of 20 left today')).toBeVisible();
    expect(button('Start training')).toBeEnabled();
  });

  it('keeps the monthly totals of earlier Free sessions while further pages load', async () => {
    const set = (id, at) => ({ id, at, mode: 'odds', count: 2, graded: 2, correct: 2, ms: 9000, solved: 0, evLoss: 0, byStreet: [], byPosition: [] });
    const months = [{ month: '2026-12-01T00:00:00.000Z', mode: 'odds', sessions: 3, count: 6, graded: 6, correct: 0 }];
    fixture({
      months, history: [set('a', '2026-12-20T10:00:00.000Z')], nextCursor: 'next',
      read: url => url.endsWith('?cursor=next') &&
        ok({ plan: 'pro', remaining: null, bank: [], history: [set('b', '2026-12-19T10:00:00.000Z')], nextCursor: null }),
    });
    render(<Mount initial={{ page: 'history' }}/>);
    fireEvent.click(await screen.findByText('Load more'));
    expect(await screen.findByText('10 hands across 5 sessions')).toBeVisible();
    click('Progress');
    expect(await screen.findByText(/earlier Free sessions count only in the monthly totals/)).toBeVisible();
  });

  it('starts a bet sizing question without a size', () => {
    const drill = Array.from({ length: 14 }, (_, i) => makeDrill('sizing', {}, 'sizes', i)).find(d => d.id === 'sizing-11');
    const run = { mode: 'sizing', phase: 'question', index: 0, records: [], entries: [{}], since: Date.now() };
    render(<TrainingExercise run={run} drill={drill} pro/>);
    click('Bet');
    expect(screen.getByLabelText('Bet size in big blinds')).toHaveValue(null);
    expect(button('Submit answer')).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
    field('Bet size in big blinds', '0');
    expect(screen.getByRole('alert')).toBeVisible();
    field('Bet size in big blinds', String(drill.solution.size));
    expect(button('Submit answer')).toBeEnabled();
  });

  it('says how much of the pot a short stack can win', async () => {
    fixture();
    const replay = structuredClone({ ...exampleReplay, hero: 0 });
    replay.setup.seats[0].stack = 35;
    const { ranked } = screenSession([{ id: 'short', name: 'Hand #1', replay }]);
    render(<Mount initial={{ page: 'personal', source: { rows: ranked, session: 'fri' } }}/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Start practice' }));
    await screen.findByText('Submit answer');
    expect(screen.getByLabelText('Poker table')).toHaveTextContent('Pot 30 bb');
    expect(screen.getByText('Only 27.5 bb of the current pot is available to win.')).toBeVisible();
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
