import { prepareInput } from '../observation/prepare.mjs';
import { learnAtPrefix } from './habits.mjs';
import { isApp } from '../observation/visits.mjs';
import { semanticRecord } from './ranking/fusion.mjs';
import { transitionRecord } from './transition.mjs';

export function learnVerifiedMemory(frames, actual, audit, { asOf } = {}) {
  const { prefix, last } = prepareInput(frames, [], asOf);
  if (last.ui && (!isApp(last.ui.app_id) || last.ui.clock !== 'device')) return null;
  return learnAtPrefix(prefix, actual, audit);
}

export function learningReceipt({ model, output, fusion }) {
  if (!fusion?.binding) return null;
  const { source, binding, intent_usable } = fusion;
  return { model, output, fusion: { source, binding, intent_usable } };
}

export function learnTransition(frames, next, audit, { asOf, prediction, requestEvidence } = {}) {
  const ctx = prepareInput(frames, [], asOf, { requestEvidence });
  const semantic = prediction && !ctx.structured ? semanticRecord(ctx, prediction, next, audit) : null;
  return transitionRecord(ctx, next, audit, semantic);
}
