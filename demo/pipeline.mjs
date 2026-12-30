// Private inference state. Only engine.mjs publishes results to callers.
import { performance } from 'node:perf_hooks';
import { snapshot, snapshotBase, SnapshotError } from './snapshot.mjs';
import { contextualPrediction } from './refine.mjs';
import { learnHabit } from './habits.mjs';
import { readDirectives } from './requests.mjs';
export { bindRequestEvidence } from './requests.mjs';
import { appPrefix, isApp } from './app-visits.mjs';
import { foregroundState } from './foreground.mjs';
import { semanticRecord } from './semantic-fusion.mjs';
import { invoke, interpret } from './model.mjs';
import { prepareInput } from './observation.mjs';
import { contextMode } from './options.mjs';
import { assembleBase as packProposal, InvalidProposal, snapshotReply } from './proposal.mjs';
import { checkRecognition } from './recognition.mjs';
import { readDescriptions } from './description.mjs';
import { captureEvidence } from './output.mjs';
import { beginTurn } from './session.mjs';
import { deadline, infer } from './inference.mjs';
import { filterResumes } from './task-context.mjs';
import { transitionRecord } from './transition-evidence.mjs';
import { annotateSemantics, featuresFor } from './semantic-options.mjs';
import { predictionPlan, rankApplications, fallbackDiagnostics } from './ranking-policy.mjs';

export { createPredictionSession } from './session.mjs';

// Read the reply before resolving optional state or control references. A
// rejected legacy plan can still carry independent text or an app ranking.
function decodeProposal(ctx, p, allowDestination = false) {
  if (!p || typeof p !== 'object' || Array.isArray(p) ||
      !['task', 'stage', 'intents', 'intent', 'scene_description'].some(k => Object.hasOwn(p, k)) &&
      !(allowDestination && p.destination)) throw new InvalidProposal('缺少提案');
  const { text, proposal } = readDescriptions(ctx, p);
  const review = ctx.structured ? checkRecognition(ctx, proposal) : { proposal };
  try {
    return { ...review, text, raw: packProposal(ctx, review.proposal) };
  } catch (error) {
    if (!(error instanceof InvalidProposal) ||
        !(text.scene || text.goals.length || (allowDestination && p.destination))) throw error;
    const raw = packProposal(ctx, { task: null, intent: null, actions: [] });
    return { raw, text, invalidSemantic: true };
  }
}

export function assembleBase(ctx, proposal) {
  return decodeProposal(ctx, proposal).raw;
}

export function prepare(frames, history = [], options = {}) {
  const { asOf, foregroundHistory, prefixOnly = false, requestEvidence, appProfiles } = options;
  let { installedApps } = options;
  if (
    typeof prefixOnly !== 'boolean' ||
    (prefixOnly && (history?.length || foregroundHistory?.length || installedApps !== undefined))
  ) {
    throw Error('prefixOnly 必须单独使用，不能携带跨会话记忆、历史或应用目录');
  }
  const retainSurfaces = contextMode(options) === 'aix';
  const ctx = prepareInput(frames, history, asOf, { prefixOnly, requestEvidence, retainSurfaces });
  if (prefixOnly) installedApps = appPrefix(ctx.prefix).map(v => v.app);
  ctx.appProfiles = appProfiles;
  ctx.foregroundState = foregroundState(ctx.prefix, foregroundHistory, ctx.request, installedApps);
  ctx.foreground = ctx.foregroundState?.forecast ?? null;
  if (prefixOnly && ctx.foreground) ctx.foreground.candidate_scope = 'prefix_only';
  return ctx;
}

export function learnVerifiedMemory(frames, actual, audit, { asOf } = {}) {
  const { prefix, last } = prepareInput(frames, [], asOf);
  if (last.ui && (!isApp(last.ui.app_id) || last.ui.clock !== 'device')) return null;
  return learnHabit(prefix, actual, audit);
}

export function learnForegroundTransition(frames, next, audit, { asOf, prediction, requestEvidence } = {}) {
  const ctx = prepareInput(frames, [], asOf, { requestEvidence });
  const semantic = prediction && !ctx.structured ? semanticRecord(ctx, prediction, next, audit) : null;
  return transitionRecord(ctx, next, audit, semantic);
}

export function forecast(frames, options = {}) {
  const ctx = prepare(frames, [], options);
  const turn = options.sessionState && beginTurn(ctx, options.sessionState, true);
  return captureEvidence(ctx, localForecast(ctx), turn && !turn.current() ? { error: 'stale' } : undefined);
}

function localForecast(ctx) {
  return {
    ...snapshotBase(ctx.last),
    next_actions: [],
    next_tasks: [],
    foreground_forecast: ctx.foreground
  };
}

function finalize(ctx, raw, request) {
  const result = contextualPrediction(ctx, raw);
  result.foreground_forecast = ctx.foreground;
  if (request) result.basis.action = 'linked_request';
  return result;
}

export function assemble(ctx, p) {
  const review = decodeProposal(ctx, p);
  const output = finalize(ctx, review.raw, false);
  if (ctx.structured) beginTurn(ctx).finish(output, review);
  annotateSemantics(output, review, ctx);
  return captureEvidence(ctx, output, review);
}

function decode(ctx, response, plan) {
  if (response?.output) {
    if (response.output.schema_version !== 1) return null;
    const packet = snapshotReply(ctx, response.output);
    if (!packet) return null;
    try {
      const raw = snapshot(ctx, filterResumes(ctx, packet));
      if (packet.basis) raw.basis = packet.basis;
      return { raw };
    } catch (error) {
      if (error instanceof SnapshotError) return null;
      throw error;
    }
  }
  try {
    return decodeProposal(ctx, response?.proposal, !!plan.payload.app_choices);
  } catch (error) {
    if (!(error instanceof InvalidProposal)) throw error;
    return null;
  }
}

// onForecast is synchronous and receives a detached snapshot. The final promise
// always belongs to the same frame, even if the caller advances its live log.
export async function predict(frames, history = [], call = invoke, options = {}) {
  const start = performance.now();
  if (typeof call !== 'function') throw Error('推理适配器必须是函数');
  const until = deadline(start, options.timeoutMs);
  const ctx = prepare(structuredClone(frames), structuredClone(history), options);
  ctx.features = featuresFor(options);
  const plan = predictionPlan(ctx, options, call === invoke);
  const local = localForecast(ctx);
  const reader = options.interpret ?? (call === invoke ? interpret : null);
  if (reader != null && typeof reader !== 'function') throw Error('语义解析适配器必须是函数');
  const { signal, onForecast } = options;
  const turn = !signal?.aborted && beginTurn(ctx, options.sessionState);
  if (turn?.previous && !plan.local) plan.payload.previous_goal = turn.previous;
  let interpretation;
  const complete = result => ({
    ...result,
    ...(interpretation && { interpretation }),
    latency_ms: Math.round(performance.now() - start)
  });
  function fallback(error, retryable = false) {
    if (turn && !turn.current()) {
      error = 'stale';
      retryable = false;
    } else if (turn && error !== 'cancelled') {
      turn.finish(local);
      annotateSemantics(local, { proposal: { intents: [], task: local.current_task?.task_type,
        task_support: 'inferred', evidence: local.current_task?.evidence } }, ctx);
    }
    return complete({
      output: captureEvidence(ctx, local, { error }),
      model: null,
      error,
      retryable,
      ...fallbackDiagnostics(ctx, plan, local, error)
    });
  }

  if (signal?.aborted) return fallback('cancelled');
  if (turn && !turn.current()) return fallback('stale');
  if (onForecast) onForecast(captureEvidence(ctx, structuredClone(local)));
  // Separate inputs and the same deadline. Custom adapters never trigger hidden network calls.
  const read = ctx.requestInput && !ctx.providedEvidence && !plan.local && reader;
  // An unchanged frame still needs a new snapshot. The native server may share
  // only pending inference. Decoding and all checks below always use this ctx.
  const pending = call === invoke && !plan.local && !ctx.requestInput && !ctx.features && !ctx.structured &&
    !ctx.last.context.explicit_action && options.pending?.(ctx, call, until);
  const limit = Math.min(until, pending?.until ?? until);
  // The structured window is private to the built-in serializer. Custom
  // adapters still receive their original cloned payload and signal.
  const provider = call === invoke && ctx.surfaces
    ? (payload, features, signal) => invoke(payload, features, signal, ctx)
    : call;
  const [result, reading] = await Promise.all([
    plan.local ? { response: { proposal: plan.local, model: 'local', tokens: { input: 0, output: 0 } } }
      : infer(ctx.features, call === invoke ? plan.payload : structuredClone(plan.payload),
        pending?.call ?? provider, limit, signal),
    read ? infer(null, structuredClone(ctx.requestInput), reader, until, signal) : null
  ]);
  if (ctx.requestInput) {
    const directives = reading?.response?.proposal?.directives;
    if (reading) ctx.directives = readDirectives(ctx, directives);
    let status = ctx.providedEvidence ? 'provided' : 'missing';
    if (reading) status = reading.error ?? (!ctx.directives ? 'malformed' :
      ctx.directives.length === directives.length ? 'parsed' : 'partial');
    interpretation = { status, count: ctx.directives?.length ?? 0, model: reading?.response?.model ?? null };
    if (turn) turn.checkDirectives();
  }
  if (result.error) return fallback(result.error, result.retryable);

  const { response } = result;
  if (call === invoke && response?.omittedHistoryViews) ctx.omitted = new Set(response.omittedHistoryViews);
  const decoded = decode(ctx, response, plan);
  if (!decoded) return fallback('malformed');
  const { raw, invalidSemantic } = decoded;
  const output = finalize(ctx, raw, plan.request);
  if (!plan.request && plan.local?.actions?.length) output.basis.action = 'local_search';
  if (!ctx.structured && !invalidSemantic) annotateSemantics(output, response.output ? response : decoded, ctx);
  const ranks = rankApplications(ctx, plan, raw, output, response, invalidSemantic);
  if (plan.deferred) ranks.deferred = 'composing';
  if (signal?.aborted) return fallback('cancelled');
  if (performance.now() >= limit) return fallback('timeout', true);
  if (turn) {
    if (!turn.finish(output, decoded)) return fallback('stale');
    annotateSemantics(output, response.output ? response : decoded, ctx);
  }
  const extra = reading?.response?.tokens;
  const tokens = extra ? {
    input: (response.tokens?.input ?? 0) + (extra.input ?? 0),
    output: (response.tokens?.output ?? 0) + (extra.output ?? 0)
  } : response.tokens;
  return complete({ output: captureEvidence(ctx, output, decoded), model: response.model, tokens, error: null, ...ranks });
}
