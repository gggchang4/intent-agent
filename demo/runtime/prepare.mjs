import { branchesFor } from '../observation/compatibility.mjs';
import { modelInput } from '../context/input.mjs';
import { prepareInput } from '../observation/prepare.mjs';
import { foregroundState } from '../forecast/foreground.mjs';
import { appPrefix } from '../observation/visits.mjs';
import { snapshotBase } from '../delivery/snapshot.mjs';
import { captureEvidence } from '../delivery/output.mjs';
import { versionOf } from '../session/version.mjs';
import { beginTurn } from '../session/session.mjs';

function observe(frames, history, options) {
  const { asOf, foregroundHistory, installedApps, prefixOnly = false, requestEvidence, appProfiles } = options;
  if (
    typeof prefixOnly !== 'boolean' ||
    (prefixOnly && (history?.length || foregroundHistory?.length || installedApps !== undefined))
  ) {
    throw Error('prefixOnly 必须单独使用，不能携带跨会话记忆、历史或应用目录');
  }
  const ctx = prepareInput(frames, history, asOf, { prefixOnly, requestEvidence });
  const directory = prefixOnly ? appPrefix(ctx.prefix).map(v => v.app) : installedApps;
  const state = foregroundState(ctx.prefix, foregroundHistory, ctx.request, directory);
  const forecast = state?.forecast ?? null;
  if (prefixOnly && forecast) forecast.candidate_scope = 'prefix_only';
  return {
    ...ctx, ...(ctx.structured && { version: versionOf(ctx) }),
    appProfiles, foregroundState: state, foreground: forecast
  };
}

export function prepare(frames, history = [], options = {}) {
  const observation = observe(frames, history, options);
  let branches;
  const prepared = { ...observation, get branches() { return branches ??= branchesFor(observation); } };
  prepared.payload = modelInput(prepared, true);
  return prepared;
}

export function preparePrediction(frames, history, options, external) {
  const observation = observe(structuredClone(frames), structuredClone(history), options);
  return { ...observation, payload: modelInput(observation, external) };
}

export function forecast(frames, options = {}) {
  const ctx = observe(frames, [], options);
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
