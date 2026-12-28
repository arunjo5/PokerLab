import { coachingFacts } from './coachingInsights.js';
import { analyzeHand } from './sessionStats.js';
import { gradingInputs, planGrades } from './sessionGrading.js';
import { playedTime } from './historyDates.js';

// v1 insight: version, holding class, missing payout, street counts,
// aggression, rule samples, grade entries, unknown cards, failed checks, priority.
// Keep the grade breakdown so filtered reports never average averages.
export function buildReportItems(hands, onProgress, background = true) {
  const items = hands.map(hand => {
    const fields = analyzeHand(hand.replay, hand.hero);
    if (!fields) throw new Error('Could not calculate stats for ' + hand.name + '.');
    const { opp: _opp, ...stats } = fields;
    if (hand.net == null) stats.net = 0;
    const insight = [...coachingFacts(hand, stats), [], hand.seat.cards?.length === 2 ? 0 : hand.decisions.length, 0, hand.best?.score || 0];
    return { handId: hand.handId, name: hand.name, playedAt: playedTime(hand), stats, insight,
      ...(hand.replay.observationKey && { observationKey: hand.replay.observationKey }) };
  });
  const { entries, tasks } = planGrades(gradingInputs(hands));
  const add = (spot, grade) => {
    const { index, street, frame } = spot;
    if (!grade) { items[index].insight[8]++; return; }
    const { points, loss, played, target, explanation, tier, limit, values } = grade;
    const action = played || values?.find(v => v.played)?.label || hands[index].decisions.find(d => d.frame === frame)?.type;
    items[index].insight[6].push([street, frame, points, loss ?? null, action || null, target || null, explanation,
      tier ?? null, limit ?? null, values?.map(v => [v.label, v.ev, +!!v.played]) || null]);
  };
  for (const entry of entries) add(entry, entry);
  for (const [i, task] of tasks.entries()) {
    let grade;
    // Never run the solver on the main thread if workers are unavailable.
    if (background) {
      try { grade = task.run(); } catch { /* count unavailable comparisons */ }
    }
    add(task.spot, grade);
    onProgress?.(i + 1, tasks.length);
  }
  return items;
}

export function storedGrades(rows) {
  const report = { totals: [0, 0, 0, 0], entries: [], unknown: 0, failed: 0, checked: 0, queued: 0 };
  rows.forEach(({ insight, stats }, index) => {
    if (insight?.[0] !== 1) return;
    const [, , , counts, , , grades, unknown, failed] = insight;
    counts.forEach((n, i) => { report.totals[i] += n; });
    report.unknown += unknown;
    report.failed += failed;
    for (const [street, frame, points, loss, played, target, explanation, tier, limit, ev] of grades) {
      report.entries.push({ index, format: stats.format, street, frame, points, loss, played, target,
        explanation, tier, limit, values: ev?.map(([label, value, chosen]) => ({ label, ev: value, played: !!chosen })) });
    }
  });
  return report;
}
