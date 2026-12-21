import { eligibleHistory } from './habits.mjs';
import { learnTrajectory, phasePrediction } from './hierarchy.mjs';
import { contradicts } from './memory-policy.mjs';

import { focus } from './scenes/places.mjs';
import { alignPlaceGoal } from './scenes/navigation.mjs';
import { excludesSort } from './scenes/video.mjs';
export { focus };

export function learnScoped(frames, actual, meta) {
  if (excludesSort(frames.at(-1))) return null;
  const row = learnTrajectory(frames, actual, meta);
  if (!row?.behavior) return row;
  const last = frames.find(f => f.current_view?.id === actual.view && f.current_view.window === actual.window);
  const kind = focus(last?.current_view, last?.action);
  return kind ? { ...row, focus: kind } : row;
}

export function scopedEvidence(ctx, history, proposed, baseline) {
  const kind = focus(ctx.v, ctx.last.action);
  if (!kind || !proposed || !baseline || proposed === baseline) return null;
  const records = eligibleHistory(ctx, history)?.records ?? [];
  const sessions = new Map();
  for (const { focus: f, session, behavior: b } of records) {
    if (
      f !== kind ||
      !Array.isArray(b?.offered) ||
      !b.offered.includes(proposed) ||
      !b.offered.includes(baseline) ||
      !b.offered.includes(b.selected)
    )
      continue;
    if (sessions.has(session) && sessions.get(session) !== b.selected) sessions.set(session, null);
    else sessions.set(session, b.selected);
  }
  const votes = [...sessions.values()].filter(Boolean);
  const support = votes.filter(v => v === proposed).length,
    rival = votes.filter(v => v === baseline).length;
  const total = votes.length;
  return { kind, total, support, rival, priorMargin: 0, recent: 0, recentRival: 0 };
}

function rankWithContext(ctx, raw, history) {
  if (excludesSort(ctx.last)) return phasePrediction({ ...ctx, lockRanking: true }, raw, []);
  const ranked = phasePrediction(ctx, raw, history);
  if (
    !['trajectory_history', 'verified_habit', 'recent_habit', 'family_rank'].includes(ranked.basis.action) ||
    !history.some(r => r.focus) ||
    !focus(ctx.v, ctx.last.action)
  )
    return ranked;
  const plain = phasePrediction({ ...ctx, history: [] }, raw, []);
  const evidence = scopedEvidence(ctx, history, ranked.next_behavior?.type, plain.next_behavior?.type);
  if (!evidence || !contradicts(evidence)) return ranked;
  // Reuse the full packet, including consistent intent links and conditional tasks.
  plain.basis.memory_gate = {
    decision: 'keep_context',
    kind: evidence.kind,
    for_memory: evidence.support,
    for_context: evidence.rival
  };
  return plain;
}

export function contextualPrediction(ctx, raw, history = ctx.history ?? []) {
  const out = rankWithContext(ctx, raw, history);
  return alignPlaceGoal(raw, out);
}
