import { activeAction, category } from './capabilities.mjs';
import { describeBehavior, familyHistory, gestureChoice } from './behavior.mjs';
import { recentChoices } from './habits.mjs';
import { constrained } from './requests.mjs';
import { draftAction, packPrediction } from './proposal.mjs';
import { isCurrent } from './snapshot.mjs';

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

function personalChoice(ctx, history, top, { leader, candidates }) {
  if (!candidates.length) return null;
  const option = hit => ctx.options.find(c => c.key === hit.key);
  if (leader)
    return { option: option(leader.hit), hit: leader.hit, reason: leader.stable ? 'verified_habit' : 'recent_habit' };
  const family = familyHistory(ctx, history);
  if (!family || family.type === category(top)) return null;
  const matches = ctx.options.filter(c => c.type === 'tap' && category(c) === family.type);
  // Category votes cannot pick an object. Require an independently verified
  // button preference on the same object and preserve the previous alternative.
  if (!matches[0]?.object_id || matches.some(c => c.object_id !== matches[0].object_id)) return null;
  const ranked = candidates.filter(c => c.hit.support >= 2 && matches.includes(option(c.hit)));
  if (!ranked.length || ranked[0].recent === ranked[1]?.recent) return null;
  const { hit } = ranked[0];
  return { option: option(hit), hit, reason: 'behavior_history' };
}

// Reserve at most one slot for a recurring alternative to an observed choice.
// No votes across objects, no replacement of the original first choice or a linked action.
function reserveAlternative(ctx, out, memory, candidates) {
  const top = out.next_actions[0];
  if (!top.object_id || out.user_intents.some(i => i.action)) return;
  const repeated = candidates
    .filter(c => c.hit.support >= 2)
    .map(c => ({ hit: c.hit, option: ctx.options.find(o => o.key === c.hit.key) }))
    .filter(c => c.option.object_id === top.object_id && category(c.option) === category(top));
  if (!repeated.some(c => c.option.target_id === top.target_id)) return;
  const rival = repeated.find(c => c.option.target_id !== top.target_id);
  if (!rival || out.next_actions.some(a => a.target_id === rival.option.target_id)) return;
  const slot = Math.min(out.next_actions.length, 2);
  const prior = out.next_actions[slot];
  if (prior && (prior.intent_ids.length || prior.memory_refs.length || prior.expected_result)) return;
  out.next_actions[slot] = draftAction('a_alternative', rival.option, [rival.hit.id]);
  memory.records.push(rival.hit);
  memory.version = 'adaptive_v1';
  return 'competing_habits';
}

function rank(ctx, out, memory, history, choices) {
  const gesture = !out.next_tasks.length && !out.user_intents.some(i => i.support === 'supported') &&
    gestureChoice(ctx);
  if (gesture && out.next_actions[0]?.type !== gesture.type) {
    const chosen = out.next_actions.find(a => a.type === gesture.type) ?? draftAction('a_gesture', gesture);
    out.next_actions = [chosen, ...out.next_actions.filter(a => a !== chosen)].slice(0, 3);
    out.summary = '当前任务中重复出现同类操作。';
    return 'gesture_history';
  }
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

  const choice = personalChoice(ctx, history, ordered[0], choices) ?? contextChoice(ctx, ordered);
  if (!choice) return 'model';
  const { option, reason, hit } = choice;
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
  if (hit) {
    memory.records.push(hit);
    memory.version = 'adaptive_v1';
    top.memory_refs.push(hit.id);
  }
  if (index !== 0) {
    out.next_actions = [top, ...out.next_actions.filter(a => a !== top)].slice(0, 3);
    out.summary = '根据当前操作与可用证据调整了下一步候选顺序。';
  }
  return reason;
}

// A visible transition can only be an alternative unless the proposal selected
// its branch explicitly. It cannot rewrite the task, object or intent.
function alternatives(ctx, out) {
  if (out.next_tasks.length || out.user_intents.some(i => i.intent_type !== 'other' || i.action)) return [];
  return out.next_actions.flatMap(a => {
    const option = optionFor(ctx, a);
    const branches = ctx.branches.filter(b => b.via === option?.key);
    if (branches.length !== 1 || branches[0].transition !== 'new' || !option.object_id) return [];
    const b = branches[0];
    return [
      {
        id: b.key,
        state: 'candidate',
        intent_id: null,
        via_action_id: a.id,
        transition: 'new',
        resume_task_id: null,
        task_type: b.type,
        app_id: b.app_id,
        object_id: option.object_id,
        goal: b.goal,
        evidence: [ctx.last.seq],
        memory_refs: []
      }
    ];
  });
}

export function contextualPrediction(ctx, raw, proposal) {
  const history = ctx.history;
  if (!isCurrent(raw, ctx.last)) throw Error('模型返回过期的页面版本');
  const out = structuredClone(raw);
  if (
    !ctx.v &&
    !ctx.last.context.explicit_action &&
    out.next_actions.length &&
    out.next_actions.every(a => ['back', 'switch_app'].includes(a.type))
  ) {
    out.next_actions = [];
    out.next_tasks = [];
    out.summary = '当前页面尚未就绪，等待控件树更新。';
  }
  const memory = structuredClone(ctx.memory);
  const rules = new Set(memory.records.filter(m => m.source === 'ui_transition').map(m => m.id));
  for (const a of out.next_actions) a.memory_refs = a.memory_refs.filter(id => !rules.has(id));
  const eligible = ctx.allowHistory && !constrained(ctx.prefix) ? history : [];
  const choices = eligible.length && out.next_actions.length ? recentChoices(ctx, eligible) : { candidates: [] };
  const action = rank(ctx, out, memory, eligible, choices);
  const backup =
    !out.next_tasks.length && choices.candidates.length && reserveAlternative(ctx, out, memory, choices.candidates);
  const conditional = proposal?.intent ? alternatives(ctx, out) : [];
  // A shared step alone cannot resolve which task will follow it.
  const shared = out.next_actions[0]?.intent_ids.length > 1;
  const result = packPrediction(ctx, memory, out, conditional);
  result.conditional_tasks = result.next_tasks
    .splice(shared ? 0 : out.next_tasks.length)
    .map((t, i) => ({ ...t, rank: i + 1 }));
  result.basis = { action, transition: result.next_tasks.length ? 'model' : null };
  if (backup) result.basis.alternatives = backup;
  result.next_behavior = describeBehavior(ctx, result, eligible, proposal);
  return result;
}
