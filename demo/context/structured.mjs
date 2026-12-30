import { systemPrompt } from './prompt.mjs';
import { fitUserMessage } from './budget.mjs';
import { InferenceError } from '../shared/inference-error.mjs';

export function jsonMessages(payload, features, objects, keys) {
  const { candidates, trajectory, current_view, ...input } = payload;
  input.current_view = current_view && { ...current_view, entities: objects.entities };
  const structured = payload.observation_version === 1;
  input.trajectory = trajectory.map(({ event, time, foreground, clock, before, after, delta, discontinuity }) => {
    const { object_id, app_id, ...fact } = event;
    for (const k of ['acted', 'shown', 'conversation_ref'])
      if (objects.refs.get(fact[k])) fact[k] = objects.refs.get(fact[k]);
    if (app_id !== foreground) fact.app_id = app_id;
    return structured ? { before, event: fact, after: { ...after }, delta, discontinuity, foreground, clock, time }
      : { event: fact, time, foreground };
  });
  input.controls = Object.fromEntries(candidates.map(({ key, target_id, object_id, entity_ref, ...control }, i) => {
    const alias = 'K' + (i + 1);
    keys.set(alias, key);
    return [alias, { ...control, entity_ref: objects.names.get(entity_ref) ?? null }];
  }));
  if (structured && !fitUserMessage(input))
    throw new InferenceError('input_budget', 'V11 核心观测超过模型输入预算，保留本地预判');
  return {
    system: systemPrompt(payload.destination_mode, features, structured),
    user: JSON.stringify(input),
    omitted: structured && input.omitted_history_views
  };
}
