import { chooseOption } from './testDropdown.js';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validOperation } from '../../backend/src/lib/training.ts';
import { defaults, finishPayload, modes } from './training.js';
import { exercise, makeSet } from './trainingDrills.js';
import { TrainingProgress } from './TrainingProgress.jsx';
import { readStudyGoal, saveStudyGoal, trainingWeeks, trendPoints, weeklyValue, weekOf, WEEK } from './trainingProgress.js';

const monday = Date.parse('2026-12-14T00:00:00Z');
const now = Date.parse('2026-12-17T14:00:00Z');
const options = { history: [], pro: true, account: 'owner', bank: [], onPractice: vi.fn(), onBank: vi.fn(), onUpgrade: vi.fn() };

function record(mode, more = {}, index = 0, config = {}) {
  const entry = makeSet(mode, { ...defaults(mode), ...config }, index + 1, 'run')[index];
  return { entry, drill: exercise(entry), grade: { correct: null }, ms: 150, ...more };
}
const yes = { grade: { correct: true } };
const no = { grade: { correct: false } };
const submit = (records, bank = [], at = now, id = 'current') =>
  finishPayload({ id, mode: 'daily', records }, bank, at).body;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('training progress', () => {
  it('preserves original skills within mixed sets without storing the board or answers', () => {
    const records = Object.keys(modes).map(key => record(key));
    records.push(record('equity', yes, 1, { difficulty: 'intermediate' }));
    const body = submit(records);
    expect(validOperation(body)).toBe(true);
    expect(body.summary.byMode.find(r => r.label === 'equity')).toMatchObject({ count: 2, graded: 1, correct: 1 });
    expect(body.summary.byDecision.map(g => g.label)).toEqual(expect.arrayContaining(['equity-hand', 'equity-range']));
    expect(JSON.stringify(body)).not.toMatch(/"seats"|"cards"|"solution"|"board"|"answer"/);
  });

  it('counts a repeat miss and a clean recovery once, excluding marks and unverified decisions', () => {
    const first = submit([record('odds', no), record('equity', no), record('river', { loss: 1 }), record('texture', { bookmark: true })]);
    const second = submit([record('odds', no), record('equity', yes), record('river'), record('texture', yes)],
      first.changes.map(c => c.item));
    expect(second.summary.reviews).toEqual({ recurring: 1, resolved: 1 });
    expect(validOperation(second)).toBe(true);
    const third = submit([record('equity', yes), record('odds', { ...yes, unsure: true })], second.changes.map(c => c.item));
    expect(third.summary.reviews).toEqual({ recurring: 0, resolved: 0 });
    const river = submit([record('river', { loss: .1 })], first.changes.map(c => c.item));
    expect(river.summary.reviews).toEqual({ recurring: 0, resolved: 1 });
  });

  it('uses UTC Mondays, weighted denominators and empty weeks, with legacy history and repeated pages', () => {
    expect(weekOf(monday)).toBe(monday);
    expect(weekOf(monday - 1)).toBe(monday - WEEK);
    const first = submit([record('equity', yes), record('river', { loss: 1.23 })]).summary;
    const legacy = { id: 'old', at: new Date(monday).toISOString(), mode: 'odds', count: 9, graded: 9, correct: 0, solved: 0 };
    const earlier = { ...legacy, id: 'earlier', at: new Date(monday - 1).toISOString() };
    const weeks = trainingWeeks([first, legacy, earlier, first, { id: 'broken', at: '!' }]);
    expect(weeks.size).toBe(2);
    const stats = weeks.get(monday);
    expect(stats).toMatchObject({ sessions: 2, count: 11, solved: 1, graded: 10, correct: 1, tracked: 1 });
    expect(weeklyValue(stats, 'accuracy')).toBe(10);
    expect(weeklyValue(stats, 'loss')).toBe(1.23);
    expect(stats.decisions.get('legacy').count).toBe(9);
    expect(trendPoints(weeks, monday, 'odds', 'accuracy').map(r => r.value)).toEqual([null, null, null, null, null, null, 0, 0]);
    expect(trendPoints(weeks, monday, 'equity', 'accuracy').at(-1).value).toBe(100);
    expect(trendPoints(weeks, monday, 'river', 'accuracy').at(-1).value).toBeNull();
  });

  it('shows the last five sessions on Free, weighted by hand, without exposing weekly reports or EV', () => {
    const history = [submit([record('odds', yes), record('river', { loss: 1.23 })]).summary,
      ...Array.from({ length: 5 }, (_, i) => submit([record('equity', no)], [], now - (i + 1) * WEEK, 'prior-' + i).summary)];
    render(<TrainingProgress {...options} history={history} pro={false}/>);
    expect(screen.getByRole('heading', { name: 'Recent sessions' })).toBeInTheDocument();
    expect(screen.getByText('1 of 5 graded')).toBeInTheDocument();
    expect(screen.getByText('20%')).toBeInTheDocument();
    const session = screen.getByRole('combobox', { name: 'Training session' });
    expect(session).toHaveTextContent('Last 5 sessions');
    chooseOption(session, 'prior-3');
    expect(screen.getByText('0 of 1 graded')).toBeVisible();
    expect(screen.queryByText('Pot odds')).toBeNull();
    chooseOption(session, 'current');
    expect(screen.getByText('Pot odds')).toBeInTheDocument();
    expect(screen.queryByText('Equity vs. a hand')).not.toBeInTheDocument();
    expect(screen.queryByText(/1\.23 bb/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Weekly report' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See Pro' }));
    expect(options.onUpgrade).toHaveBeenCalledOnce();
  });

  it('saves and identifies both heads-up drill types in decision reports', () => {
    const body = submit([
      record('preflop', {}, 0, { seats: 2, decision: 'vs3bet' }),
      record('preflop', {}, 1, { seats: 2, decision: 'vsLimp' }),
    ]);
    expect(validOperation(body)).toBe(true);
    render(<TrainingProgress {...options} history={[body.summary]}/>);
    expect(screen.getByText('Button vs 3-bet')).toBeVisible();
    expect(screen.getByText('Big blind vs limp')).toBeVisible();
  });

  it('supports interactive weekly reports, comparable EV and exercise filters', () => {
    const current = submit([record('equity', yes), record('river', { loss: .2 })]);
    const prior = submit([record('equity', no), record('river', { loss: 1.3 })], [], now - WEEK, 'prior');
    const history = [current.summary, prior.summary];
    render(<TrainingProgress {...options} history={history} bank={prior.changes.map(c => c.item)}/>);
    expect(screen.getByText('−1.10 bb vs. prior week')).toBeInTheDocument();
    expect(screen.getByText('+100 pts vs. prior week')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'EV loss' }));
    expect(screen.getByRole('button', { name: /Dec 14, 2026, 0.20 bb per solve/ })).toBeInTheDocument();
    chooseOption(screen.getByLabelText('Filter trends by exercise'), 'equity');
    expect(screen.getByText(/No river estimates/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Accuracy' }));
    fireEvent.click(screen.getByRole('button', { name: /Dec 7, 2026, 0% accuracy/ }));
    expect(screen.getByLabelText('Report week')).toHaveValue(String(monday - WEEK));
    expect(within(screen.getByRole('table')).getByText('1.30 bb')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2 spots due now' }));
    expect(options.onBank).toHaveBeenCalledOnce();
  });

  it('scopes the weekly goal to the current account, week and skill', () => {
    const history = [submit([record('odds', yes), record('equity', no)]).summary];
    const { rerender } = render(<TrainingProgress {...options} history={history}/>);
    fireEvent.click(screen.getByRole('button', { name: 'Edit weekly goal' }));
    chooseOption(screen.getByLabelText('Focus'), 'odds');
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save goal' }));
    expect(readStudyGoal('owner')).toEqual({ mode: 'odds', target: 8 });
    expect(screen.getByText('1 / 8 hands')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Practice goal' }));
    expect(options.onPractice).toHaveBeenCalledWith('odds');
    rerender(<TrainingProgress {...options} account="another" history={[]}/>);
    expect(screen.getByText('0 / 30 hands')).toBeInTheDocument();
    expect(saveStudyGoal('owner', { mode: 'texture', target: 0 })).toBe(false);
    expect(saveStudyGoal('owner', { mode: 'unknown', target: 30 })).toBe(false);
  });

  it('keeps the report available when browser storage is blocked and discloses unsaved edits', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage unavailable'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
    render(<TrainingProgress {...options}/>);
    fireEvent.click(screen.getByRole('button', { name: 'Edit weekly goal' }));
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save goal' }));
    expect(screen.getByText('0 / 50 hands')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This goal will reset');
  });
});
