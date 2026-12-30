import { withChoices, appProfile } from './destination.mjs';
import { withPrior } from './prior.mjs';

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

export function rankingInput(ctx, options, mode, local) {
  const finalOrder = mode === 'llm_final';
  const dependency = mode === 'dependency' || mode === 'shadow';
  const multiple = ctx.foreground?.candidate_count >= 2;
  const query = dependency && multiple && !local && !ctx.request && !ctx.foreground.transition_evidence;
  const profile = ctx.foregroundState?.earlier.length ? 'personal' : options.installedApps ? 'directory' : 'prefix';
  let base = ctx.payload;
  if (finalOrder && multiple) base = withPrior(ctx, options.appProfiles);
  if (query) base = withChoices(ctx, options.appProfiles);
  const providers = mode === 'adaptive' && !local ? externalCapabilities(ctx, options) : null;
  if (providers) base = { ...base, external_capabilities: [...providers.keys()].sort() };
  return { mode, finalOrder, dependency, query, profile, providers, payload: base };
}
