import { modelAdapter } from '../model/transport.mjs';
import { withChoices, appProfile } from '../destination.mjs';
import { withPrior } from '../llm-prior.mjs';
import { checkedSignals, semanticInput } from '../semantic-options.mjs';
import { localProposal } from '../prediction/requests.mjs';
import { publicRankingModes, rankingMode } from './options.mjs';

const modes = new Set([...publicRankingModes, 'intent', 'task', 'joint']);

// Expose the capability set, never the directory, app rankings or personal paths.
// Keep providers in statistical order locally so the proposal cannot invent an app.
function externalCapabilities(ctx, options) {
  if (!options.appProfiles || !options.installedApps || ctx.requestInput || !ctx.foreground?.candidate_count)
    return null;
  const local = appProfile(options.appProfiles, ctx.foreground.current_app_id)?.capabilities ?? [];
  const providers = new Map();
  for (const { app_id } of ctx.foregroundState.pool) {
    const offered = appProfile(options.appProfiles, app_id)?.capabilities ?? [];
    for (const name of new Set(offered)) {
      if (local.includes(name) || name === 'other' || name === 'unknown') continue;
      if (!providers.has(name)) providers.set(name, []);
      providers.get(name).push(app_id);
    }
  }
  return providers.size ? providers : null;
}

// Resolve once, before invoking the model. The historical "grounded" preset
// turns on both enhanced recognition and final ranking; either can run alone.
export function predictionPlan(ctx, options, adapter) {
  const builtIn = adapter === undefined;
  const requested = rankingMode(options);
  if (!modes.has(requested)) throw Error('未知语义融合模式');
  // Structured recognition never asks the LLM for a destination or reorders
  // the local forecast from hypotheses. Keep legacy experiments independent.
  const mode = ctx.structured ? 'off' : requested;
  // Custom V9 adapters can still inspect branches. The V10 model never consumes them.
  if (builtIn) delete ctx.payload.branches;
  const finalOrder = mode === 'llm_final';
  const dependency = mode === 'dependency' || mode === 'shadow';
  const multiple = ctx.foreground?.candidate_count >= 2;
  const shortcut = builtIn && !ctx.features && !(finalOrder && multiple);
  const request = shortcut && options.resolveRequests !== false && ctx.request;
  const deferred = shortcut && !ctx.requestInput && !ctx.last.context.explicit_action &&
    ctx.last.action?.type === 'edit' && ctx.last.action.composing === true;
  const local = request || (deferred ? { task: null, intents: [], actions: [] } :
    shortcut && !ctx.structured && localProposal(ctx));
  const query = dependency && multiple && !local && !ctx.request && !ctx.foreground.transition_evidence;
  const profile = ctx.foregroundState?.earlier.length ? 'personal' : options.installedApps ? 'directory' : 'prefix';
  let base = ctx.payload;
  if (finalOrder && multiple) base = withPrior(ctx, options.appProfiles);
  if (query) base = withChoices(ctx, options.appProfiles);
  const signals = ctx.features?.input ? checkedSignals(ctx.prefix, options.observation) : null;
  const providers = mode === 'adaptive' && !local ? externalCapabilities(ctx, options) : null;
  ctx.externalCapabilities = providers;
  if (providers) base = { ...base, external_capabilities: [...providers.keys()].sort() };
  const payload = semanticInput(base, ctx, ctx.features, signals);
  const provider = builtIn ? modelAdapter(ctx) : { predict: adapter };
  const reader = options.interpret ?? provider.interpret;
  if (reader != null && typeof reader !== 'function') throw Error('语义解析适配器必须是函数');
  const shareable = builtIn && !local && !ctx.requestInput && !ctx.features && !ctx.structured &&
    !ctx.last.context.explicit_action;
  return {
    providers, deferred, mode, finalOrder, dependency, query, profile, payload, request, local,
    builtIn, shareable, predict: provider.predict,
    reader: ctx.requestInput && !ctx.providedEvidence && !local ? reader : null
  };
}
