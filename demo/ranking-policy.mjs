import { withChoices, decision } from './destination.mjs';
import { withPrior } from './llm-prior.mjs';
import { applyFinalOrder } from './llm-ranking.mjs';
import { gated } from './dependency-rank.mjs';
import dependencyPolicy from './dependency-policy.json' with { type: 'json' };
import { fuseForeground } from './semantic-fusion.mjs';
import { checkedSignals, semanticInput } from './semantic-options.mjs';
import { localProposal } from './requests.mjs';
import { publicRankingModes, rankingMode } from './options.mjs';

const modes = new Set([...publicRankingModes, 'intent', 'task', 'joint']);

// Resolve once, before invoking the model. The historical "grounded" preset
// turns on both enhanced recognition and final ranking; either can run alone.
export function predictionPlan(ctx, options, allowShortcut) {
  const mode = rankingMode(options);
  if (!modes.has(mode)) throw Error('未知语义融合模式');
  const signals = ctx.features?.input ? checkedSignals(ctx.prefix, options.observation) : null;
  const multiple = ctx.foreground?.candidate_count >= 2;
  if (ctx.direct) {
    const rankApps = mode !== 'off';
    const input = rankApps && multiple ? withChoices(ctx, options.appProfiles, 'direct') : ctx.payload;
    return { mode: rankApps ? 'direct' : 'off', payload: semanticInput(input, ctx, ctx.features, signals) };
  }
  const finalOrder = mode === 'llm_final';
  const dependency = mode === 'dependency' || mode === 'shadow';
  const shortcut = allowShortcut && !ctx.features && !(finalOrder && multiple);
  const request = shortcut && options.resolveRequests !== false && ctx.request;
  const local = request || (shortcut && localProposal(ctx));
  const query = dependency && multiple && !local && !ctx.request && !ctx.foreground.transition_evidence;
  const profile = ctx.foregroundState?.earlier.length ? 'personal' : options.installedApps ? 'directory' : 'prefix';
  let base = ctx.payload;
  if (finalOrder && multiple) base = withPrior(ctx, options.appProfiles);
  if (query) base = withChoices(ctx, options.appProfiles);
  const payload = semanticInput(base, ctx, ctx.features, signals);
  return { mode, finalOrder, dependency, query, profile, payload, request, local };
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
  const { mode, finalOrder, dependency, query, local } = plan;
  const { model, proposal } = response;
  if (ctx.direct) {
    if (mode === 'off' || !ctx.foreground?.candidate_count) return {};
    const ranking = applyFinalOrder(output, ctx.foregroundState, proposal?.destination);
    ranking.mode = mode;
    // Only a marked fallback may carry the local ranker's independent predictions.
    if (ranking.source !== 'fallback') {
      const f = output.foreground_forecast;
      f.timing = null;
      f.outside = null;
      delete f.transition_evidence;
    }
    return { ranking };
  }
  const fusion = fuseForeground(ctx, raw, output, {
    model,
    local: !!local,
    mode: finalOrder ? 'off' : dependency ? 'adaptive' : mode
  });
  const diagnostics = fusion ? { fusion } : {};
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
