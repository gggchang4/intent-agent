import { actionOptions } from './controls.mjs';
import {
  observedEntity, requestInput, bindRequestEvidence, readDirectives, explicitRequest, linkedObject
} from './requests.mjs';
import { matchesContext } from './compatibility.mjs';
import { sessionState, taskContext } from './task.mjs';
import { publicMemory } from './public.mjs';
import { interactionContext, readSurfaces } from './interaction.mjs';
import { normalize, record, requireValue } from './normalize.mjs';

const matchesForeground = f => f.current_view?.app_id === f.context.foreground_app_id;

function contextMemory(ctx, link) {
  const { last, v } = ctx;
  const summaries = ctx.history.filter(row => row.source !== 'verified_habit').map(publicMemory);
  requireValue(summaries.length <= 24, '页面与任务记忆最多 24 条');
  const records = summaries
    .filter(row => {
      if (row.source !== 'ui_transition') return matchesContext(row, ctx, link);
      return (
        v &&
        row.app_id === v.app_id &&
        row.app_build === v.app_build &&
        row.page === v.page &&
        ctx.options.some(c => c.type === 'tap' && c.operation === row.operation)
      );
    })
    .map(({ scope, ...row }) => row);
  return {
    session: last.session,
    seq: last.seq,
    revision: last.revision,
    records
  };
}

function scopedHistory(history, owner, allowed) {
  return history.filter(row => {
    if (row.source === 'verified_habit') return allowed; // Locally matched by hashed owner in habits.
    if (row.user_ref != null && row.user_ref !== owner) return false;
    if (row.source === 'ui_transition') return allowed || row.user_ref == null;
    // Anonymous L2/L3 fixtures are valid only in anonymous sessions.
    return (
      allowed && (row.user_ref ?? null) === owner && (row.source === 'personal_L2' || row.source === 'personal_L3')
    );
  });
}

export function prepareInput(frames, history = [], asOf, { prefixOnly = false, requestEvidence } = {}) {
  requireValue(Array.isArray(history) && history.length <= 512 && history.every(record), '记忆必须是记录数组');
  const prefix = normalize(frames, asOf);
  const surfaces = readSurfaces(prefix);
  const last = prefix.at(-1);
  const allowHistory = !prefixOnly && prefix.every(f => f.context.personalization !== false);
  history = scopedHistory(history, last.context.user_ref ?? null, allowHistory);
  const v = matchesForeground(last) ? last.current_view : null;
  const objects = Object.fromEntries(Object.keys(v?.entities ?? {}).map((key, i) => [key, 'obj_' + (i + 1)]));
  const entityRef = observedEntity(last, v);
  const base = sessionState(prefix, objects, entityRef);
  const state = surfaces ? interactionContext(surfaces, base) : base;
  const { trajectory, sources, liveEvents } = state;
  const events = trajectory.map(step => step.event);
  const options = actionOptions(last, v, objects);
  const facts = {
    structured: !!surfaces, surfaces, state, prefix, last, v, objects, entityRef,
    events, liveEvents, options, history, allowHistory, sources, taskContext: taskContext(prefix)
  };
  const input = { ...facts, requestInput: requestInput(facts) };
  const directives = input.requestInput && requestEvidence && requestEvidence.scope === bindRequestEvidence(input).scope
    ? readDirectives(input, requestEvidence.directives) : null;
  const observation = {
    ...input, directives, providedEvidence: directives !== null,
    memory: contextMemory(input, linkedObject(input))
  };
  return { ...observation, request: explicitRequest(observation) };
}
