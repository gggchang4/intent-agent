import { behaviorLabels, category, numericKeyboard } from './capabilities.mjs';
import { eligibleHistory } from './habits.mjs';

export { category };

export function familyHistory(ctx, history, transfer = false) {
  if (!history.length) return null;
  const rows = eligibleHistory(ctx, history, { behaviorOnly: transfer })?.records ?? [];
  const sessions = new Map();
  for (const { behavior: b, session, at } of rows) {
    if (!b || !Array.isArray(b.offered) || !b.offered.includes(b.selected)) continue;
    const previous = sessions.get(session);
    if (!previous || previous.at < at) sessions.set(session, { ...b, at });
    else if (previous.at === at && previous.selected !== b.selected) previous.selected = null;
  }
  const recent = [...sessions.values()].sort((a, b) => b.at - a.at);
  const offers = new Set(ctx.options.filter(o => o.type === 'tap').map(category));
  const leaders = [];
  for (const type of offers) {
    if (type === 'other') continue;
    const votes = recent.filter(v => v.offered.includes(type) &&
      (!transfer || v.offered.some(other => other !== type && other !== 'other' && offers.has(other))));
    let weight = 0,
      positive = 0,
      support = 0;
    for (const [i, v] of votes.entries()) {
      const w = 0.8 ** i;
      weight += w;
      if (v.selected === type) {
        support++;
        positive += w;
      }
    }
    // A transferable preference needs independent evidence across providers.
    if (
      transfer &&
      new Set(
        votes
          .filter(v => v.selected === type)
          .map(v => v.provider)
          .filter(Boolean)
      ).size < 2
    )
      continue;
    if (support >= 4 && support / votes.length >= 0.65 && positive / weight >= 0.65)
      leaders.push({ type, support, total: votes.length, recent_share: Number((positive / weight).toFixed(4)) });
  }
  return leaders.length === 1 ? leaders[0] : null;
}

// Without page or object semantics, estimate only the motor action. The type
// must identify a single currently available option. Never choose between controls.
export function gestureChoice(ctx) {
  if (!ctx.v || ctx.v.page || ctx.requestInput || ctx.last.context.explicit_action ||
      Object.keys(ctx.objects).length || ctx.options.some(c => c.operation || c.behavior)) return null;
  const counts = new Map();
  let total = 0;
  for (const seq of ctx.state.active?.evidence ?? []) {
    if (!ctx.sources.has(seq)) continue;
    const { kind } = ctx.state.facts.get(seq).event;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    total++;
  }
  const type = [...counts].find(([, n]) => n >= 2 && n * 2 > total)?.[0];
  const options = ctx.options.filter(c => c.type === type);
  return type && options.length === 1 ? options[0] : null;
}

function coarse(type, basis) {
  return { type, label: behaviorLabels[type], specificity: 'behavior_only', basis, action_ids: [] };
}

// Both local and full forecasts may report a behavior with no concrete action.
export function pageBehavior(ctx) {
  if (!ctx.v || ctx.last.context.explicit_action) return null;
  const controls = ctx.options.filter(o => o.type === 'tap');
  const action = ctx.last.action;
  if ((!action || action.type === 'tap') && numericKeyboard(controls)) return coarse('input', 'page_affordance');
  const prev = ctx.prefix.at(-2)?.current_view;
  if (
    controls.length < 2 ||
    action?.type !== 'tap' ||
    !prev ||
    action.app_id !== ctx.v.app_id ||
    prev.app_id !== ctx.v.app_id ||
    prev.window !== action.window ||
    prev.id !== action.view ||
    prev.app_build !== ctx.v.app_build
  )
    return null;
  const type = category(prev.targets[action.target_id]);
  return type && type !== 'other' && controls.every(c => category(c) === type) ? coarse(type, 'page_affordance') : null;
}

export function describeBehavior(ctx, out, history, proposal) {
  for (const action of out.next_actions) action.behavior_type = category(action);
  const top = out.next_actions[0];
  const guess = proposal?.behavior;
  const linked = top && ctx.options.some(o => o.key === proposal?.actions?.[0] &&
    o.target_id === top.target_id && o.type === top.type);
  const valid = typeof guess === 'string' && Object.hasOwn(behaviorLabels, guess) && guess !== 'other' &&
    !ctx.requestInput && Array.isArray(proposal?.evidence) && proposal.evidence.length &&
    proposal.evidence.every(n => ctx.liveEvents.has(n)) &&
    proposal.evidence.some(n => ctx.state.active?.evidence.includes(n));
  if (valid && linked && top.behavior_type === 'other') top.behavior_type = guess;
  const type = top?.behavior_type;
  if (!type) {
    if (valid && !proposal.actions.length && ctx.v) return coarse(guess, 'model');
    const page = pageBehavior(ctx);
    if (page || !history.length) return page;
    const exact = familyHistory(ctx, history);
    if (exact) return coarse(exact.type, 'behavior_history');
    const shared = familyHistory(ctx, history, true);
    return shared ? coarse(shared.type, 'shared_behavior') : null;
  }
  if (type === 'other') return null;
  const basis = out.basis.action;
  return {
    type,
    label: behaviorLabels[type],
    basis,
    specificity: basis === 'behavior_history' ? 'family_first' : 'ranked',
    action_ids: out.next_actions.filter(a => a.behavior_type === type).map(a => a.id)
  };
}
