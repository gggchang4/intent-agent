import { prepareInput } from '../observation.mjs';
import { foregroundState } from '../foreground.mjs';
import { appPrefix } from '../app-visits.mjs';
import { snapshotBase } from '../delivery/snapshot.mjs';
import { captureEvidence } from '../delivery/output.mjs';
import { beginTurn } from '../session.mjs';

export function prepare(frames, history = [], { asOf, foregroundHistory, installedApps, prefixOnly = false, requestEvidence, appProfiles } = {}) {
  if (
    typeof prefixOnly !== 'boolean' ||
    (prefixOnly && (history?.length || foregroundHistory?.length || installedApps !== undefined))
  ) {
    throw Error('prefixOnly 必须单独使用，不能携带跨会话记忆、历史或应用目录');
  }
  const ctx = prepareInput(frames, history, asOf, { prefixOnly, requestEvidence });
  if (prefixOnly) installedApps = appPrefix(ctx.prefix).map(v => v.app);
  ctx.appProfiles = appProfiles;
  ctx.foregroundState = foregroundState(ctx.prefix, foregroundHistory, ctx.request, installedApps);
  ctx.foreground = ctx.foregroundState?.forecast ?? null;
  if (prefixOnly && ctx.foreground) ctx.foreground.candidate_scope = 'prefix_only';
  return ctx;
}

export function forecast(frames, options = {}) {
  const ctx = prepare(frames, [], options);
  const turn = options.sessionState && beginTurn(ctx, options.sessionState, true);
  return captureEvidence(ctx, localForecast(ctx), turn && !turn.current() ? { error: 'stale' } : undefined);
}

export function localForecast(ctx) {
  return {
    ...snapshotBase(ctx.last),
    next_actions: [],
    next_tasks: [],
    foreground_forecast: ctx.foreground
  };
}
