import { decision } from './destination.mjs';
import { applyFinalOrder, ordinalForecast } from './llm-ranking.mjs';
import { gated } from './dependency-rank.mjs';
import dependencyPolicy from './dependency-policy.json' with { type: 'json' };
import { fuseForeground } from './semantic-fusion.mjs';

function transferCandidate(ctx, plan, output, proposal) {
  const top = output.next_actions[0];
  if (!top?.object_id || !top.intent_ids.length) return null;
  const choice = ctx.options.find(c => c.target_id === top.target_id && c.type === top.type);
  if (choice?.key !== proposal?.actions?.[0]) return null;
  const ref = ctx.state.current?.entities[choice.entity_ref]?.ref;
  if (!ref) return null;
  const linked = output.user_intents.filter(row => top.intent_ids.includes(row.id));
  if (!linked.length || linked.some(row => row.object_id !== top.object_id ||
      !row.evidence.includes(ctx.last.seq) || !row.evidence.some(seq => {
        const event = ctx.state.facts.get(seq)?.event;
        return event?.thread === ctx.state.progress.active && event?.acted === ref &&
          seq < ctx.last.seq && ctx.sources.has(seq);
      }))) return null;
  const needs = new Set(linked.map(row => row.requires));
  const [capability] = needs;
  const providers = plan.providers.get(capability);
  if (needs.size !== 1 || !providers) return null;
  const target = providers[0];
  const guarded = ctx.state.progress.suspended.length || ctx.foregroundState.earlier.length ||
    ctx.foreground.transition_evidence || ctx.memory.records.length || ctx.last.context.explicit_action;
  if (guarded || providers.length > 1)
    return { target, capability, reason: guarded ? 'prior_evidence' : 'competing_providers' };
  const prior = output.foreground_forecast;
  if (prior.destinations[0]?.app_id === target) return { target, capability, reason: 'agreement' };
  const order = [...new Set([target, ...prior.destinations.map(d => d.app_id)])].slice(0, 3);
  output.foreground_forecast = ordinalForecast(prior, order);
  return { target, capability, reason: 'applied' };
}

function projectDependency(ctx, output, proposal, plan) {
  const { profile, mode, payload } = plan;
  const { pool } = ctx.foregroundState;
  const d = decision(payload, proposal?.destination);
  const { ranking, reason } = gated(pool, ctx.taskContext?.from_app_id, d, dependencyPolicy[profile]);
  const prior = ctx.foreground.destinations;
  const destinations = ranking.slice(0, 3).map(({ app_id, score }) => ({ app_id, rank_weight: score }));
  if (reason === 'applied' && mode === 'dependency') {
    output.foreground_forecast = { ...ctx.foreground, destinations };
  }
  const remaining = proposal?.destination?.remaining;
  return {
    mode,
    profile,
    reason,
    decision: d,
    prior,
    destinations,
    ...(d.reason === 'valid' && typeof remaining === 'string' && { remaining: remaining.trim().slice(0, 160) }),
    top_changed: destinations[0]?.app_id !== prior[0]?.app_id
  };
}

// Only one strategy may replace the prior. Even with fusion off, a verified
// observation may later be bound to the prediction for learning.
export function rankApplications(ctx, plan, raw, output, response, invalidSemantic) {
  if (ctx.structured) return {};
  const { mode, finalOrder, dependency, query, local } = plan;
  const { model, proposal } = response;
  const fusion = fuseForeground(ctx, raw, output, {
    model,
    local: !!local,
    mode: finalOrder ? 'off' : dependency ? 'adaptive' : mode
  });
  const diagnostics = fusion ? { fusion } : {};
  if (plan.providers && model && model !== 'local' && !invalidSemantic && !response.output && fusion?.reason !== 'applied') {
    const transfer = transferCandidate(ctx, plan, output, proposal);
    if (transfer) diagnostics.transfer = transfer;
  }
  if (finalOrder) {
    const failure = !model || model === 'local' || !proposal ? 'malformed' : undefined;
    diagnostics.ranking = applyFinalOrder(output, ctx.foregroundState, proposal?.destination, failure);
    if (invalidSemantic) diagnostics.ranking.semantic_invalid = true;
  } else if (dependency) {
    const protectedPrior =
      local ||
      ctx.request ||
      ctx.foreground?.transition_evidence ||
      fusion?.reason === 'applied' ||
      fusion?.source === 'memory' ||
      response.output ||
      !model ||
      model === 'local';
    diagnostics.dependency =
      query && !protectedPrior
        ? projectDependency(ctx, output, proposal, plan)
        : { mode, reason: protectedPrior ? 'prior_evidence' : 'no_alternative' };
  }
  return diagnostics;
}

export function fallbackDiagnostics(ctx, plan, output, reason) {
  if (plan.finalOrder) return { ranking: applyFinalOrder(output, ctx.foregroundState, null, reason) };
  if (plan.dependency) return { dependency: { mode: plan.mode, reason } };
  return {};
}
