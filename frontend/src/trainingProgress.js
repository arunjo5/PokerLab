import { modes } from './training.js';

export const WEEK = 7 * 86400000;
const defaultGoal = { target: 30, mode: 'all' };
const storageKey = account => 'pokerlab:study-goal:' + account;
function validGoal(goal) {
  return Number.isInteger(goal?.target) && goal.target >= 1 && goal.target <= 700 &&
    typeof goal.mode === 'string' && (goal.mode === 'all' || Object.hasOwn(modes, goal.mode));
}

export function readStudyGoal(account) {
  if (account) {
    try {
      const goal = JSON.parse(localStorage.getItem(storageKey(account)));
      if (validGoal(goal)) return goal;
    } catch { /* Storage can be unavailable in private browsing. */ }
  }
  return { ...defaultGoal };
}

export function saveStudyGoal(account, goal) {
  if (!account || !validGoal(goal)) return false;
  try {
    localStorage.setItem(storageKey(account), JSON.stringify({ mode: goal.mode, target: goal.target }));
    return true;
  } catch { return false; }
}

export function clearStudyGoal(account) {
  try { localStorage.removeItem(storageKey(account)); } catch { /* Storage may be blocked. */ }
}

// Use the same UTC calendar as exercise allowances. A Monday anchor avoids
// treating a local daylight-saving transition as an extra day of practice.
export function weekOf(time) {
  const date = new Date(time);
  date.setUTCHours(0, 0, 0, 0);
  return date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
}

const totals = () => ({ count: 0, graded: 0, correct: 0, evLoss: 0, solved: 0 });
export const weeklyStats = () => ({
  ...totals(), sessions: 0, recurring: 0, resolved: 0, tracked: 0,
  skills: new Map(), decisions: new Map(),
});
function add(total, row) {
  for (const key of ['count', 'graded', 'correct', 'evLoss', 'solved']) total[key] += row[key] || 0;
}
function addGroup(map, label, row) {
  if (!map.has(label)) map.set(label, totals());
  add(map.get(label), row);
}

// Keep numerators and denominators until display. A one-hand session
// should never carry the weight of a full set of 100.
function groupedTraining(history, byWeek) {
  const weeks = new Map(), seen = new Set();
  for (const session of history) {
    const weekStart = weekOf(session.at);
    if (!Number.isFinite(weekStart) || !session.count || (session.id && seen.has(session.id))) continue;
    const start = byWeek ? weekStart : 'all';
    seen.add(session.id);
    if (!weeks.has(start)) weeks.set(start, weeklyStats());
    const week = weeks.get(start);
    add(week, session);
    week.sessions++;
    if (session.byMode) {
      for (const group of session.byMode) addGroup(week.skills, group.label, group);
    } else if (session.mode !== 'mistakes') {
      // Older mixed mistake sets lack the original exercise identifiers.
      addGroup(week.skills, session.mode, session);
    }
    if (session.byDecision) {
      for (const group of session.byDecision) addGroup(week.decisions, group.label, group);
    } else {
      addGroup(week.decisions, 'legacy', session);
    }
    if (session.reviews) {
      week.tracked++;
      week.recurring += session.reviews.recurring;
      week.resolved += session.reviews.resolved;
    }
  }
  return weeks;
}

export const trainingWeeks = history => groupedTraining(history, true);
export const trainingTotals = history => groupedTraining(history, false).get('all');

export function weeklyValue(week, metric) {
  if (!week?.count) return null;
  if (metric === 'accuracy') return week.graded ? 100 * week.correct / week.graded : null;
  if (metric === 'loss') return week.solved ? week.evLoss / week.solved : null;
  return week.count;
}

// Include inactive weeks explicitly. Missing data and 0% accuracy have
// different meanings, even when their bars have the same height.
export function trendPoints(weeks, end, mode, metric) {
  return Array.from({ length: 8 }, (_, i) => {
    const start = end - (7 - i) * WEEK;
    const week = weeks.get(start);
    const stats = mode === 'all' ? week : week?.skills.get(mode);
    return { start, value: weeklyValue(stats, metric), count: stats?.count || 0 };
  });
}
