import { performance } from 'node:perf_hooks';
import { accountScope } from './identity.mjs';
import { observedViewId, SnapshotError } from './snapshot.mjs';
import { contextualPrediction } from './refine.mjs';
import { learnHabit } from './habits.mjs';
import { readDirectives } from './requests.mjs';
export { bindRequestEvidence } from './requests.mjs';
import { appPrefix } from './app-visits.mjs';
import { foregroundState } from './foreground.mjs';
import { semanticRecord } from './semantic-fusion.mjs';
import { pageBehavior } from './behavior.mjs';
import { invoke, interpret } from './model.mjs';
import { prepareInput } from './observation.mjs';
import { assembleBase, InvalidProposal, snapshotReply } from './proposal.mjs';
import { deadline, infer } from './inference.mjs';
import { filterResumes } from './task-context.mjs';
import { transitionRecord } from './transition-evidence.mjs';
import { annotateSemantics, featuresFor } from './semantic-options.mjs';
import { predictionPlan, rankApplications, fallbackDiagnostics } from './ranking-policy.mjs';

export { assembleBase };
export const engineVersion = 11;

export function prepare(frames, history = [], { asOf, foregroundHistory, installedApps, prefixOnly = false, requestEvidence } = {}) {
  if (
    typeof prefixOnly !== 'boolean' ||
    (prefixOnly && (history?.length || foregroundHistory?.length || installedApps !== undefined))
  ) {
    throw Error('prefixOnly 必须单独使用，不能携带跨会话记忆、历史或应用目录');
  }
  const ctx = prepareInput(frames, history, asOf, { prefixOnly, requestEvidence });
  if (prefixOnly) installedApps = appPrefix(ctx.prefix).map(v => v.app);
  ctx.foregroundState = foregroundState(ctx.prefix, foregroundHistory, ctx.request, installedApps);
  ctx.foreground = ctx.foregroundState?.forecast ?? null;
  if (prefixOnly && ctx.foreground) ctx.foreground.candidate_scope = 'prefix_only';
  return ctx;
}

export function learnVerifiedMemory(frames, actual, audit, { asOf } = {}) {
  const { prefix, state } = prepareInput(frames, [], asOf);
  return learnHabit(prefix, actual, audit, { state });
}

export function learnForegroundTransition(frames, next, audit, { asOf, prediction, requestEvidence } = {}) {
  const ctx = prepareInput(frames, [], asOf, { requestEvidence });
  const semantic = prediction ? semanticRecord(ctx, prediction, next, audit) : null;
  return transitionRecord(ctx, next, audit, semantic);
}

export function forecast(frames, options = {}) {
  return localForecast(prepare(frames, [], options));
}

function localForecast(ctx) {
  const { session, seq, revision, context } = ctx.last;
  const scope = accountScope(session, context.user_ref);
  return {
    engine_version: engineVersion,
    schema_version: 1,
    session,
    through_seq: seq,
    revision,
    as_of: ctx.last.available_at,
    observed: {
      session,
      seq,
      revision,
      view: observedViewId(ctx.last),
      foreground_app_id: context.foreground_app_id,
      ...(scope && { account_scope: scope })
    },
    prediction_status: 'abstained',
    next_actions: [],
    next_tasks: [],
    next_behavior: pageBehavior(ctx),
    task_context: ctx.taskContext,
    progress: ctx.state.progress,
    foreground_forecast: ctx.foreground
  };
}

function finalize(ctx, raw, request, proposal) {
  const result = contextualPrediction(ctx, raw, proposal);
  result.progress = ctx.state.progress;
  if (ctx.taskContext) result.task_context = ctx.taskContext;
  if (ctx.foreground?.candidate_count) result.foreground_forecast = ctx.foreground;
  if (request) {
    result.basis.action = 'linked_request';
    if (result.next_behavior) result.next_behavior.basis = 'linked_request';
    if (result.next_tasks.length) result.basis.transition = 'linked_request';
  }
  return result;
}

export function assemble(ctx, p) {
  const output = finalize(ctx, assembleBase(ctx, p), false, p);
  annotateSemantics(output, { proposal: p }, ctx);
  return output;
}

function decode(ctx, response, plan) {
  if (response?.output) {
    const packet = snapshotReply(ctx, response.output);
    return packet && { raw: filterResumes(ctx, packet) };
  }
  try {
    return { raw: assembleBase(ctx, response?.proposal) };
  } catch (error) {
    if (!(error instanceof InvalidProposal)) throw error;
    // The destination is validated independently of task/action fields.
    if (!plan.payload.app_choices || !response?.proposal?.destination) return null;
    return { raw: assembleBase(ctx, { task: null, intent: null, actions: [] }), invalidSemantic: true };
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
  let interpretation;
  const complete = result => ({
    ...result,
    ...(interpretation && { interpretation }),
    engine_version: engineVersion,
    latency_ms: Math.round(performance.now() - start)
  });
  function fallback(error, retryable = false) {
    return complete({
      output: local,
      model: null,
      error,
      retryable,
      ...fallbackDiagnostics(ctx, plan, local, error)
    });
  }

  const { signal, onForecast } = options;
  if (signal?.aborted) return fallback('cancelled');
  if (onForecast) onForecast(structuredClone(local));
  // Separate inputs and the same deadline. Custom adapters never trigger hidden network calls.
  const read = ctx.requestInput && !ctx.providedEvidence && !plan.local && reader;
  // An unchanged frame still needs a new snapshot. The native server may share
  // only pending inference. Decoding and all checks below always use this ctx.
  const pending = call === invoke && !plan.local && !ctx.requestInput && !ctx.features && !ctx.structured &&
    !ctx.last.context.explicit_action && options.pending?.(ctx, call, until);
  const limit = Math.min(until, pending?.until ?? until);
  const [result, reading] = await Promise.all([
    plan.local ? { response: { proposal: plan.local, model: 'local', tokens: { input: 0, output: 0 } } }
      : infer(ctx.features, call === invoke ? plan.payload : structuredClone(plan.payload),
        pending?.call ?? call, limit, signal),
    read ? infer(null, structuredClone(ctx.requestInput), reader, until, signal) : null
  ]);
  if (ctx.requestInput) {
    const directives = reading?.response?.proposal?.directives;
    if (reading) ctx.directives = readDirectives(ctx, directives);
    let status = ctx.providedEvidence ? 'provided' : 'missing';
    if (reading) status = reading.error ?? (!ctx.directives ? 'malformed' :
      ctx.directives.length === directives.length ? 'parsed' : 'partial');
    interpretation = { status, count: ctx.directives?.length ?? 0, model: reading?.response?.model ?? null };
  }
  if (result.error) return fallback(result.error, result.retryable);

  const { response } = result;
  const decoded = decode(ctx, response, plan);
  if (!decoded) return fallback('malformed');
  const { raw, invalidSemantic } = decoded;
  let output;
  try {
    output = finalize(ctx, raw, plan.request, response.output || invalidSemantic ? null : response.proposal);
  } catch (error) {
    if (response.output && error instanceof SnapshotError) return fallback('malformed');
    throw error;
  }
  if (!plan.request && plan.local?.actions?.length) output.basis.action = 'local_search';
  if (!invalidSemantic) annotateSemantics(output, response, ctx);
  const ranks = rankApplications(ctx, plan, raw, output, response, invalidSemantic);
  if (plan.deferred) ranks.deferred = 'composing';
  if (signal?.aborted) return fallback('cancelled');
  if (performance.now() >= limit) return fallback('timeout', true);
  const extra = reading?.response?.tokens;
  const tokens = extra ? {
    input: (response.tokens?.input ?? 0) + (extra.input ?? 0),
    output: (response.tokens?.output ?? 0) + (extra.output ?? 0)
  } : response.tokens;
  return complete({ output, model: response.model, tokens, error: null, ...ranks });
}
