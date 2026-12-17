import { performance } from 'node:perf_hooks';
import { observedViewId } from '../replay/chain.mjs';
import { contextualPrediction, learnScoped } from './contextual.mjs';
import { foregroundForecast } from './foreground.mjs';
import { pageBehavior } from './hierarchy.mjs';
import { invoke, invokeLegacy } from './model.mjs';
import { normalize, prepareInput, publicContext } from './observation.mjs';
import { assembleBase } from './proposal.mjs';
import { localProposal } from './refine.mjs';
import { filterResumes } from './task-context.mjs';
import { transitionRecord } from './transition-evidence.mjs';

export { assembleBase };
export const engineVersion = 7;

export function prepare(frames, history = [], {asOf, foregroundHistory} = {}) {
  const ctx = prepareInput(frames, history, asOf);
  ctx.foreground = foregroundForecast(ctx.prefix, foregroundHistory, ctx.request);
  return ctx;
}

export function learnVerifiedMemory(frames, actual, audit, {asOf} = {}) {
  return learnScoped(normalize(frames, asOf), actual, audit);
}

export function learnForegroundTransition(frames, next, audit, {asOf} = {}) {
  return transitionRecord(prepareInput(frames, [], asOf), next, audit);
}

export function forecast(frames, {asOf, foregroundHistory} = {}) {
  const ctx = prepare(frames, [], {asOf, foregroundHistory});
  const {session, seq, revision, context} = ctx.last;
  return {
    engine_version:engineVersion, schema_version:1, session, through_seq:seq, revision,
    observed:{session, seq, revision, view:observedViewId(ctx.last), foreground_app_id:context.foreground_app_id},
    prediction_status:'abstained', next_actions:[], next_tasks:[], next_behavior:pageBehavior(ctx),
    task_context:ctx.taskContext, foreground_forecast:ctx.foreground
  };
}

function finalize(ctx, raw, request) {
  const result = contextualPrediction(ctx, raw, ctx.history);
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
  return finalize(ctx, assembleBase(ctx, p), false);
}

async function modelResponse(ctx, call) {
  if (call !== invoke || process.env.DEEPSEEK_API_KEY || process.env.AGENT1_REUSE_V1 !== '1') {
    return call(ctx.payload);
  }
  const frames = ctx.prefix.map(({context, ...frame}) => ({...frame, context:publicContext(context)}));
  return invokeLegacy(frames, ctx.records);
}

export async function predict(frames, history = [], call = invoke, options = {}) {
  const start = performance.now();
  const ctx = prepare(frames, history, options);
  // An injected caller must see every request, even if a local rule would resolve it.
  const request = call === invoke && options.resolveRequests !== false && ctx.request;
  const fast = request || (call === invoke && localProposal(ctx));
  const response = fast ? {proposal:fast, model:'local', tokens:{input:0,output:0}} : await modelResponse(ctx, call);
  const raw = response.output ? filterResumes(ctx, response.output) : assembleBase(ctx, response.proposal);
  const output = finalize(ctx, raw, request);
  if (!request && fast?.actions?.length) output.basis.action = 'local_search';
  return {output, latency_ms:Math.round(performance.now()-start), model:response.model,
    tokens:response.tokens, error:null, engine_version:engineVersion};
}
