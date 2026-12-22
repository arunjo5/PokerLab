import { useEffect, useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { runAnalysis, unitName, useSavedImports } from './coachingData.js';
import { readStudyGoal } from './trainingProgress.js';
import { dailyPlan } from './dailyPractice.js';
import { countLabel } from './training.js';

// Reuse the recommendation only for the same set of saved imports.
export function usePracticeFocus(account, pro, enabled, savedImports) {
  const { groups, paid, error, reload } = useSavedImports(account, pro, enabled, savedImports);
  const [snapshot, setSnapshot] = useState(null);
  const current = snapshot?.groups === groups ? snapshot : null;
  useEffect(() => {
    if (!groups || current) return;
    const ac = new AbortController();
    const { signal } = ac;
    async function recommend() {
      let best = null;
      for (const [unit, hands] of groups) {
        const result = await runAnalysis(hands, { pro: paid, practiceOnly: true }, signal);
        const top = result.findings[0];
        if (top && (!best || top.sample > best.sample)) {
          const { id, mode, config, title, sample, hits } = top;
          best = { id, mode, config, title, sample, hits, unit };
        }
      }
      if (!signal.aborted) setSnapshot({ groups, best });
    }
    recommend().catch(() => { if (!signal.aborted) setSnapshot({ groups, failed: true }); });
    return () => ac.abort();
  }, [groups, current, paid]);
  return { snapshot: error ? { failed: true } : current, retry: reload };
}

export function DailyPractice({ account, focus, clear, recommendation, pro, remaining, history, bank, busy, start, navigate }) {
  const { snapshot, retry } = recommendation;
  const goal = useMemo(() => pro ? readStudyGoal(account) : null, [account, pro]);
  if (!pro && !remaining) return null;
  if (!focus && !snapshot) return <div className="tr-daily-loading" role="status">Preparing today’s practice…</div>;
  const target = focus || snapshot?.best;
  const plan = dailyPlan({ focus: target, pro, remaining, bank, history, goal });
  return <section className="tr-panel tr-daily" aria-labelledby="daily-title">
    <div className="tr-daily-title">
      <h2 id="daily-title">{focus ? 'Targeted practice' : 'Today’s practice'}</h2>
      <p>{plan.note}{target ? ' · ' + unitName(target.unit) : ''}</p>
      {focus ? <button className="tr-text" onClick={clear}>Use today’s mix</button> :
        target ? <button className="tr-text" onClick={() => navigate('leaks', target.unit)}>View finding <ArrowRight size={14}/></button> : null}
    </div>
    <ol>
      {plan.blocks.map(block => <li key={block.title}><strong>{block.count}</strong>{block.title}</li>)}
    </ol>
    <div className="tr-daily-start">
      <button className="btn btn-primary" disabled={busy}
        onClick={() => start({ mode: 'daily', plan, custom: pro, seconds: 0, deferred: false })}>
        Start {countLabel(plan.count)} <ArrowRight size={15}/>
      </button>
      {!pro && <small>Uses {plan.count} of {remaining} left today.</small>}
    </div>
    {!focus && snapshot.failed && <small className="tr-daily-retry">Saved hands unavailable. Using training data only.{' '}
      <button className="tr-text" onClick={retry}>Retry import analysis</button></small>}
  </section>;
}
