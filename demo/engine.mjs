import { performance } from 'node:perf_hooks';
import { observedViewId } from '../replay/chain.mjs';
import { contextualPrediction, learnScoped } from './contextual.mjs';
import { appPrefix } from './app-visits.mjs';
import { foregroundState } from './foreground.mjs';
import { fuseForeground, semanticRecord } from './semantic-fusion.mjs';
import { pageBehavior } from './hierarchy.mjs';
import { invoke, invokeLegacy } from './model.mjs';
import { normalize, prepareInput, publicContext } from './observation.mjs';
import { assembleBase } from './proposal.mjs';
import { localProposal } from './refine.mjs';
import { filterResumes } from './task-context.mjs';
import { transitionRecord } from './transition-evidence.mjs';
import { withChoices, decision } from './destination.mjs';
import {stages} from './vocabulary.mjs';
import {checkedSignals,featuresFor,semanticInput,semanticState} from './semantic-options.mjs';
import { withPrior } from './llm-prior.mjs';
import { applyFinalOrder } from './llm-ranking.mjs';
import { gated } from './dependency-rank.mjs';
import dependencyPolicy from './dependency-policy.json' with {type:'json'};

export { assembleBase };
export const engineVersion = 8;

export function prepare(frames, history = [], {asOf, foregroundHistory, installedApps, prefixOnly=false} = {}) {
  if(typeof prefixOnly!=='boolean'||(prefixOnly&&(history.length||foregroundHistory?.length||installedApps!==undefined)))
    throw Error('prefixOnly 必须单独使用，不能携带跨会话记忆、历史或应用目录');
  const ctx = prepareInput(frames, history, asOf);
  if(prefixOnly){
    installedApps=appPrefix(ctx.prefix).map(v=>v.app);
    delete ctx.payload.context.previous_completed_sessions;
  }
  ctx.foregroundState = foregroundState(ctx.prefix, foregroundHistory, ctx.request, installedApps);
  ctx.foreground = ctx.foregroundState?.forecast ?? null;
  if(prefixOnly&&ctx.foreground)ctx.foreground.candidate_scope='prefix_only';
  return ctx;
}

export function learnVerifiedMemory(frames, actual, audit, {asOf} = {}) {
  return learnScoped(normalize(frames, asOf), actual, audit);
}

export function learnForegroundTransition(frames, next, audit, {asOf, prediction} = {}) {
  const ctx = prepareInput(frames, [], asOf);
  const semantic = prediction ? semanticRecord(ctx, prediction, next, audit) : null;
  return transitionRecord(ctx, next, audit, semantic);
}

export function forecast(frames, options = {}) {
  return localForecast(prepare(frames, [], options));
}

function localForecast(ctx) {
  const {session, seq, revision, context} = ctx.last;
  return {
    engine_version:engineVersion, schema_version:1, session, through_seq:seq, revision, as_of:ctx.last.available_at,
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
  if(ctx.payload.app_choices)return call(ctx.payload);
  if (call !== invoke || process.env.DEEPSEEK_API_KEY || process.env.AGENT1_REUSE_V1 !== '1') {
    return call(ctx.payload);
  }
  const frames = ctx.prefix.map(({context, ...frame}) => ({...frame, context:publicContext(context)}));
  return invokeLegacy(frames, ctx.records);
}

// Independent of saved personal labels. Evidence and diagnostics stay outside
// the Agent 2 projection. Only one semantic branch can rewrite the prior.
function projectDependency(ctx,output,proposal,options){
  const {pool,earlier}=ctx.foregroundState;
  const d=decision(ctx.payload,proposal?.destination);
  const profile=earlier.length?'personal':options.installedApps?'directory':'prefix';
  const {ranking,reason}=gated(pool,ctx.taskContext?.from_app_id,d,dependencyPolicy[profile]);
  const prior=ctx.foreground.destinations;
  const destinations=ranking.slice(0,3).map(({app_id,score})=>({app_id,rank_weight:score}));
  if(reason==='applied'&&options.semanticFusion==='dependency')
    output.foreground_forecast={...ctx.foreground,destinations};
  const remaining=proposal?.destination?.remaining;
  return {mode:options.semanticFusion,profile,reason,decision:d,prior,destinations,
    ...(d.reason==='valid'&&typeof remaining==='string'&&{remaining:remaining.trim().slice(0,160)}),
    top_changed:destinations[0]?.app_id!==prior[0]?.app_id};
}

export async function predict(frames, history = [], call = invoke, options = {}) {
  const start = performance.now();
  const features=featuresFor(options);
  const finalOrder=!!features||options.semanticFusion==='llm_final'||options.semanticFusion==='grounded';
  // Freeze references before yielding to an asynchronous model. Profiles,
  // catalog and historical foreground events are projected synchronously.
  const ctx = finalOrder ? prepare(structuredClone(frames),structuredClone(history),options)
    : prepare(frames, history, options);
  if(features)ctx.features=features;
  if(features||finalOrder&&ctx.foreground?.candidate_count>=2)
    return modelRanking(ctx,call,options,start);
  // An injected caller must see every request, even if a local rule would resolve it.
  const request = call === invoke && options.resolveRequests !== false && ctx.request;
  const fast = request || (call === invoke && localProposal(ctx));
  const experimental=['dependency','shadow'].includes(options.semanticFusion);
  const query=experimental&&!fast&&!ctx.request&&!ctx.foreground?.transition_evidence&&
    ctx.foreground?.candidate_count>=2;
  if(query)ctx.payload=withChoices(ctx,options.appProfiles);
  // An asynchronous timeout must not re-read a caller's moving frame log.
  const fallback=query?localForecast(ctx):null;
  let response;
  try{
    response=fast?{proposal:fast,model:'local',tokens:{input:0,output:0}}:await modelResponse(ctx,call);
  }catch(error){
    if(!query||!['TimeoutError','AbortError'].includes(error.name))throw error;
    return {output:fallback,dependency:{reason:'timeout'},model:null,
      latency_ms:Math.round(performance.now()-start),error:null,engine_version:engineVersion};
  }
  let raw;
  try{
    raw=response.output?filterResumes(ctx,response.output):assembleBase(ctx,response.proposal);
  }catch(error){
    if(!query||response.output||!/字段不完整|候选集合外/.test(error.message))throw error;
    raw=assembleBase(ctx,{task:null,intent:null,actions:[]});
  }
  const output = finalize(ctx, raw, request);
  if (!request && fast?.actions?.length) output.basis.action = 'local_search';
  const mode=finalOrder||options.semanticFusion===false?'off':experimental?'adaptive':options.semanticFusion;
  const fusion = fuseForeground(ctx, raw, output, {model:response.model,local:!!fast,mode});
  let dependency;
  if(experimental){
    const protectedPrior=fast||ctx.request||ctx.foreground?.transition_evidence||
      fusion?.reason==='applied'||fusion?.source==='memory'||response.output||!response.model||response.model==='local';
    dependency=query&&!protectedPrior?projectDependency(ctx,output,response.proposal,options):
      {mode:options.semanticFusion,reason:protectedPrior?'prior_evidence':'no_alternative'};
  }
  const ranking=finalOrder?applyFinalOrder(output,ctx.foregroundState):undefined;
  return {output, latency_ms:Math.round(performance.now()-start), model:response.model, ...(ranking&&{ranking}),
    tokens:response.tokens, error:null, engine_version:engineVersion, ...(fusion && {fusion}),
    ...(dependency&&{dependency})};
}

// This branch has no local shortcut or post-model ranker. Task/action
// validation is independent of destination validation.
async function modelRanking(ctx,call,options,start){
  const signals=ctx.features?.input?checkedSignals(ctx.prefix,options.observation):null;
  const base=ctx.foreground?.candidate_count>=2?withPrior(ctx,options.appProfiles):ctx.payload;
  const payload=semanticInput(base,ctx,ctx.features,signals);
  let response;
  try{
    response=ctx.features?await call(payload,ctx.features):await call(payload);
  }catch(error){
    const failure=['TimeoutError','AbortError'].includes(error.name)?'timeout':'unavailable';
    const output=localForecast(ctx);
    const ranking=applyFinalOrder(output,ctx.foregroundState,null,failure);
    return {output,ranking,model:null,latency_ms:Math.round(performance.now()-start),
      error:failure,engine_version:engineVersion};
  }
  const proposal=response?.proposal;
  let raw,invalidSemantic=false;
  try{
    raw=assembleBase(ctx,proposal);
  }catch(error){
    if(!/字段不完整|候选集合外/.test(error.message))throw error;
    invalidSemantic=true;
    raw=assembleBase(ctx,{task:null,intent:null,actions:[]});
  }
  const output=finalize(ctx,raw,false);
  if(ctx.features&&!invalidSemantic)output.semantic_state=semanticState(output,proposal,
    ctx.features.vocabulary?undefined:stages);
  const model=response?.model;
  // A binding may still be verified after the switch. No history vote is
  // permitted to replace the model's decision on the current observation.
  const fusion=fuseForeground(ctx,raw,output,{model,mode:'off'});
  const failed=!model||model==='local'||!proposal?'malformed':undefined;
  const ranking=applyFinalOrder(output,ctx.foregroundState,proposal?.destination,failed);
  if(invalidSemantic)ranking.semantic_invalid=true;
  return {output,ranking,model,tokens:response?.tokens,error:null,engine_version:engineVersion,
    latency_ms:Math.round(performance.now()-start),...(fusion&&{fusion})};
}
