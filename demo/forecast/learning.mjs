import { prepareInput } from '../observation/prepare.mjs';
import { learnHabit } from '../habits.mjs';
import { isApp } from '../app-visits.mjs';
import { semanticRecord } from '../semantic-fusion.mjs';
import { transitionRecord } from '../transition-evidence.mjs';

export function learnVerifiedMemory(frames, actual, audit, { asOf } = {}) {
  const { prefix, last } = prepareInput(frames, [], asOf);
  if (last.ui && (!isApp(last.ui.app_id) || last.ui.clock !== 'device')) return null;
  return learnHabit(prefix, actual, audit);
}

export function learnForegroundTransition(frames, next, audit, { asOf, prediction, requestEvidence } = {}) {
  const ctx = prepareInput(frames, [], asOf, { requestEvidence });
  const semantic = prediction && !ctx.structured ? semanticRecord(ctx, prediction, next, audit) : null;
  return transitionRecord(ctx, next, audit, semantic);
}
