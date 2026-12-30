import { activeAction, category } from '../shared/capabilities.mjs';
import { recentChoices } from '../forecast/habits.mjs';
import { constrained } from '../observation/requests.mjs';
import { draftAction } from './proposal.mjs';
import { checkAction } from '../delivery/snapshot.mjs';

function optionFor(ctx, a) {
  return ctx.options.find(
    c => c.type === a.type && c.target_id === a.target_id && c.operation === a.operation && c.object_id === a.object_id
  );
}

// Context can break ties inside an existing list. A position on a different
// page, a stale control or a different object is not evidence for this step.
function contextChoice(ctx, ordered) {
  const { v, last } = ctx;
  const a = activeAction(last);
  const top = ordered[0];
  if (!a || a.window !== v.window || ordered.length < 2) return null;
  if (
    a.type === 'back' &&
    category(top) === 'browse' &&
    top.object_id &&
    ctx.entityRef !== null &&
    top.object_id === ctx.objects[ctx.entityRef]
  ) {
    const alternative = ordered.find(
      c => c.object_id === top.object_id && c.operation && c.operation !== top.operation
    );
    if (alternative) return { option: alternative, reason: 'avoid_reopen' };
  }
  const prev = ctx.prefix.at(-2)?.current_view;
  if (
    a.type !== 'tap' ||
    !prev ||
    prev.id !== a.view ||
    prev.window !== v.window ||
    prev.app_id !== v.app_id ||
    prev.app_build !== v.app_build ||
    prev.page !== v.page ||
    prev.id === v.id ||
    !Array.isArray(prev.visible_order) ||
    !Array.isArray(v.visible_order) ||
    !top.operation ||
    !ordered.every(c => c.operation === top.operation)
  )
    return null;
  const control = prev.targets[a.target_id];
  if (
    !control ||
    control.label !== a.label ||
    !control.actions.includes('tap') ||
    prev.visible_order.includes(a.target_id) ||
    !v.visible_order.includes(top.target_id)
  )
    return null;

  // Only a proven change in the order of the same list justifies using position.
  // Do not treat a new page of results or a reused target ID as a demotion.
  const before = prev.targets[prev.visible_order[0]];
  if (!before) return null;
  const prior = prev.entities[before.entity_ref];
  const current = v.entities[top.entity_ref];
  if (!prior || !current || before.operation !== top.operation || prior.type !== current.type) return null;
  const ref = prior.object_ref || current.object_ref ? 'object_ref' : 'name';
  if (
    !current[ref] ||
    prior[ref] !== current[ref] ||
    [prev, v].some(view => Object.values(view.entities).filter(e => e[ref] === current[ref]).length !== 1)
  )
    return null;
  const first = ordered.find(c => c.target_id === v.visible_order[0]);
  if (first && first !== top && typeof first.label === 'string' && first.label.trim())
    return { option: first, reason: 'sorted_position' };
}

function personalChoice(ctx, top) {
  if (!ctx.allowHistory || !ctx.history.length) return null;
  const { leader, candidates, family } = recentChoices(ctx, ctx.history);
  if (!candidates.length) return null;
  const option = hit => ctx.options.find(c => c.key === hit.key);
  if (leader)
    return { option: option(leader.hit), reason: leader.stable ? 'verified_habit' : 'recent_habit' };
  if (!family || family.type === category(top)) return null;
  const matches = ctx.options.filter(c => c.type === 'tap' && category(c) === family.type);
  // Category votes cannot pick an object. Require an independently verified
  // button preference on the same object and preserve the previous alternative.
  if (!matches[0]?.object_id || matches.some(c => c.object_id !== matches[0].object_id)) return null;
  const ranked = candidates.filter(c => c.hit.support >= 2 && matches.includes(option(c.hit)));
  if (!ranked.length || ranked[0].recent === ranked[1]?.recent) return null;
  const { hit } = ranked[0];
  return { option: option(hit), reason: 'behavior_history' };
}

function rank(ctx, out) {
  if (!out.next_actions.length) return 'abstained';
  const ordered = out.next_actions.map(a => optionFor(ctx, a));
  if (!ordered.every(Boolean)) throw Error('当前页面无对应候选');
  if (
    !ctx.v ||
    !ordered[0].target_id ||
    out.next_tasks.length ||
    constrained(ctx.prefix) ||
    out.next_actions.some(a => a.memory_refs.length || a.expected_result)
  )
    return 'model';

  const choice = personalChoice(ctx, ordered[0]) ?? contextChoice(ctx, ordered);
  if (!choice) return 'model';
  const { option, reason } = choice;
  const index = ordered.indexOf(option);
  const first = out.next_actions[0];
  const selected = out.next_actions[index];
  // Never manufacture a link to a new goal. Structured candidates may only be
  // re-ordered within the same evidence group; object assignments never move.
  if (
    out.user_intents.some(i => i.action) &&
    (!selected ||
      first.object_id !== selected.object_id ||
      JSON.stringify(first.intent_ids) !== JSON.stringify(selected.intent_ids))
  )
    return 'model';
  const top = selected ?? draftAction('a_memory', option);
  if (!selected) checkAction(ctx, top);
  if (index !== 0) {
    out.next_actions = [top, ...out.next_actions.filter(a => a !== top)].slice(0, 3);
  }
  return reason;
}

export function contextualPrediction(ctx, raw) {
  // Keep the original semantic proposal for foreground fusion. Reordering
  // replaces only the action array and never rewrites a checked link.
  const out = { ...raw };
  if (
    !ctx.v &&
    !ctx.last.context.explicit_action &&
    out.next_actions.length &&
    out.next_actions.every(a => ['back', 'switch_app'].includes(a.type))
  ) {
    out.next_actions = [];
    out.next_tasks = [];
  }
  out.basis = { action: rank(ctx, out) };
  return out;
}
