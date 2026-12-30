import {recordKey as hash, validKey as key} from '../../shared/identity.mjs';
import {isCurrent} from '../../delivery/snapshot.mjs';
import { observedGoal } from '../../observation/activity.mjs';
import { primaryIntent, semanticKey } from '../../shared/intent.mjs';
import {expanded} from '../../shared/vocabulary.mjs';
import {isApp} from '../../observation/visits.mjs';

const {tasks, stages, intents} = expanded;
const text = s => typeof s === 'string' && !!s.trim();
const known = (set, value) => set.has(value) && value !== 'other';
const maxAge = 30 * 86400000;

// Identity is local to one user, app pair and build. No action, target app,
// title, goal text, LLM confidence or future observation is a matching feature.
function pathOf({prefix,last,v,taskContext}, packet) {
  const user = last.context.user_ref, app = last.context.foreground_app_id;
  if (!text(user) || !isApp(app) || !text(v?.app_build) || v.app_id !== app ||
      !isApp(taskContext?.from_app_id) || last.context.explicit_action ||
      prefix.some(f => f.context.user_ref !== user || f.context.personalization === false)) return null;
  // Legacy rows have no support information. Never use them as verified
  // semantic evidence for a graded prediction. App visits remain usable.
  // Flat labels and compositions must not become negative examples of one another.
  const version = packet?.user_intents?.some(i => i.action) ? 'semantic-v4'
    : packet?.semantic_state === undefined ? 'semantic-v2' : 'semantic-v3';
  return hash(version,user,taskContext.from_app_id,app,v.app_build);
}

function signal(path, packet, view, ignoreIntent = false) {
  const task = packet.current_task, intent = semanticKey(primaryIntent(packet));
  if (!known(tasks,task?.task_type) || !known(stages,task.stage) ||
      task.app_id !== packet.observed.foreground_app_id) return null;
  // A repeated content screen can be classified as either results or details.
  // A fallback must agree on its page and operation set, not just the app.
  const ops = [...new Set(Object.values(view.targets ?? {}).map(t=>t.operation).filter(text))].sort();
  const screen = ['details','results'].includes(task.stage) && text(view.page) && ops.length
    ? hash(path,'screen',task.task_type,view.page,ops) : null;
  return {path, task:hash(path,task.task_type,task.stage), screen,
    intent:!ignoreIntent && (Array.isArray(intent) || known(intents,intent)) ? hash(path,intent) : null};
}

// Task and intent each require a valid event after proposal filtering.
// An inference may consult verified history but cannot train it.
function semanticAccess(packet) {
  const state = packet.semantic_state, intent = primaryIntent(packet);
  if (packet.user_intents?.length > 1) return 'none';
  if (intent?.action && (!state || state.intent?.status !== intent.support || semanticKey(intent) === 'other')) return 'none';
  if (state === undefined) return 'learn'; // Standard V8 has no support fields.
  const eligible = (label, row) =>
    label?.mapping === 'mapped' &&
    !label.source &&
    ['supported', 'inferred'].includes(label.status) &&
    Array.isArray(row?.evidence) &&
    row.evidence.length > 0;
  if (!eligible(state?.task, packet.current_task) || !eligible(state?.intent, intent))
    return 'none';
  return state.task.status === 'supported' && state.intent.status === 'supported' ? 'learn' : 'read';
}

function binding(tag, p) {
  const intent = primaryIntent(p);
  const evidence = p.semantic_state ? [p.current_task.evidence, intent.evidence, intent.object_id, intent.intent_type] : [];
  return hash(tag, p.session, p.through_seq, p.revision, p.as_of, p.observed.view, ...evidence);
}

// A model label may condition a past choice, never supervise it. Bind the
// frozen result to this exact observation and require a subsequent receipt.
export function semanticRecord(ctx, prediction, next, audit) {
  const p = prediction?.output, info = prediction?.fusion, path = pathOf(ctx,p);
  if (!path || !p || !info?.binding || info.source !== 'model' || semanticAccess(p) !== 'learn' ||
      !isCurrent(p,ctx.last) || ctx.request ||
      p.as_of !== ctx.last.available_at || !text(prediction.model) || prediction.model === 'local') return null;
  if (p.semantic_state && !observedGoal(ctx,primaryIntent(p))) return null;
  const cue = signal(path,p,ctx.v,info.intent_usable === false);
  const predicted = Date.parse(audit?.predicted_at);
  // A later return to the same app does not revive a stale model response.
  const first = Array.isArray(next) ? next[0] : next;
  const seen = Date.parse((Array.isArray(next) ? next.at(-1) : next)?.available_at);
  const verified = Date.parse(audit?.verified_at);
  if (!cue || info.binding !== binding(cue,p) ||
      !(Date.parse(p.as_of) <= predicted && predicted < Date.parse(first?.event_at) &&
        seen <= verified)) return null;
  return {...cue, predicted_at:audit.predicted_at};
}

function observations(earlier, path, cutoff, current) {
  const receipts = new Set(), votes = new Map();
  for (const row of earlier) {
    const tag = row.semantic;
    if (!isApp(row.app) || row.app === current || tag?.path !== path ||
        !key(tag.task) || (tag.intent !== null && !key(tag.intent)) ||
        !key(tag.receipt) || receipts.has(tag.receipt) || row.t < cutoff-maxAge ||
        !(Date.parse(tag.observed_at) <= Date.parse(tag.predicted_at) &&
          Date.parse(tag.predicted_at) < row.t && row.t <= Date.parse(row.available_at) &&
          Date.parse(row.available_at) <= Date.parse(tag.verified_at) &&
          Date.parse(tag.verified_at) < cutoff)) continue;
    receipts.add(tag.receipt);
    const vote = {app:row.app, task:tag.task, intent:tag.intent, screen:key(tag.screen)?tag.screen:null};
    const session = row.session ?? row.s, old = votes.get(session);
    if (old === undefined) votes.set(session,vote);
    else if (old?.app !== vote.app || old.task !== vote.task || old.intent !== vote.intent ||
      old.screen !== vote.screen) votes.set(session,null);
  }
  return [...votes.values()].filter(Boolean);
}

// Learn only the incremental redistribution relative to this same A → B
// path. Shrink the conditional rate toward the path, then apply the ratio
// to the entire V7 pool before truncation. Timing and outside stay separate.
const fusionPolicy = Object.freeze({strength:2, min:3, lift:.5});
function rerank(pool, votes, cue, mode, policy) {
  const joint = mode === 'joint' || mode === 'adaptive';
  if (mode !== 'task' && !cue.intent) return {reason:'unknown_intent'};
  // An unclassified intent can describe an opportunity for a different
  // task. It never counts as evidence against a known intent on the same task.
  const backoff = mode === 'adaptive' && policy.stageBackoff !== false && !!cue.screen &&
    !votes.some(v=>v.task===cue.task && v.intent===cue.intent) &&
    votes.some(v=>v.screen===cue.screen && v.intent===cue.intent);
  const sameTask = backoff ? v=>v.screen === cue.screen : v=>v.task === cue.task;
  const matches = v => (mode === 'intent' || sameTask(v)) && (mode === 'task' || v.intent === cue.intent);
  const totals = new Map(), hits = new Map();
  let n = 0, other = 0;
  for (const v of votes) {
    if (mode !== 'task' && !v.intent && !(joint && !sameTask(v))) continue;
    totals.set(v.app,(totals.get(v.app) ?? 0)+1);
    if (matches(v)) {
      hits.set(v.app,(hits.get(v.app) ?? 0)+1);
      n++;
    } else other++;
  }
  const stats = {matched:n,comparison:other,...(backoff && {stage_backoff:true})};
  if (n < policy.min || other < policy.min) return {...stats,reason:'low_support'};
  const rates = pool.map(({app_id,score}) => {
    const yes = hits.get(app_id) ?? 0, total = totals.get(app_id) ?? 0;
    const base = (total + 1/pool.length)/(n+other+1);
    const ratio = (yes/base + policy.strength)/(n + policy.strength);
    return {app_id, score:score*ratio, yes, lift:yes/n - (total-yes)/other};
  });
  const sorted = rates.toSorted((a,b) => b.yes-a.yes);
  const best = sorted[0];
  if (best.yes === sorted[1].yes || best.lift <= 0) return {...stats,reason:'no_contrast'};
  if (mode === 'adaptive' && (best.lift < policy.lift || best.yes/n < .65))
    return {...stats,reason:'weak_evidence'};
  const mass = rates.reduce((sum,r) => sum+r.score,0);
  if (!(mass > 0)) return {...stats,reason:'no_mass'};
  const destinations = rates.sort((a,b) => b.score-a.score).slice(0,3)
    .map(({app_id,score}) => ({app_id,rank_weight:score/mass}));
  if (mode === 'adaptive' && destinations[0].app_id !== pool[0].app_id &&
      destinations[0].app_id !== best.app_id) return {...stats,reason:'conflicting_rank'};
  return {...stats, support:best.yes, reason:'applied',destinations};
}

// Called only after final semantic ranking. The public diagnostics live
// outside output so neither the model request nor Agent 2 sees the history.
export function fuseForeground(ctx, raw, output, {model,local,mode='adaptive',policy=fusionPolicy}) {
  const path = pathOf(ctx,output);
  if (!path) return null;
  if (ctx.request) return {source:'request',reason:'explicit_request'};
  if (ctx.requestInput) return {source:'request',reason:'language_evidence'};
  if (local || !text(model) || model === 'local') return {source:'local',reason:'not_model'};
  if (!isCurrent(raw,ctx.last) || raw.as_of !== ctx.last.available_at)
    return {source:'derived',reason:'stale_prediction'};
  if (ctx.memory.records.some(r => r.source !== 'ui_transition') ||
      ['recent_habit','verified_habit','behavior_history'].includes(output.basis?.action)) return {source:'memory',reason:'personal_rerank'};
  if (raw.basis || raw.current_task?.task_type !== output.current_task?.task_type ||
      raw.current_task?.stage !== output.current_task?.stage) return {source:'derived',reason:'changed_task'};
  const permission = semanticAccess(output);
  if (permission === 'none') return {source:'model',mode,intent_usable:false,reason:'insufficient_evidence'};
  const changed = JSON.stringify(semanticKey(primaryIntent(raw))) !== JSON.stringify(semanticKey(primaryIntent(output)));
  const cue = signal(path,output,ctx.v,changed);
  if (!cue) return {source:'model',reason:'unknown_task'};
  const info = {source:'model',mode,intent_usable:!!cue.intent};
  if (permission === 'learn') info.binding = binding(cue,output);
  const prior = ctx.foreground;
  if (mode === 'off') return {...info,reason:'disabled'};
  if (!prior || prior.candidate_count < 2) return {...info,reason:'no_alternative'};
  if (prior.transition_evidence) return {...info,reason:'observed_control'};
  if (changed && mode !== 'task') return {...info,reason:'changed_intent'};
  if (!['task','intent','joint','adaptive'].includes(mode)) throw Error('未知语义融合模式');
  const {pool,earlier} = ctx.foregroundState;
  const votes = observations(earlier,path,Date.parse(ctx.prefix[0].event_at),prior.current_app_id);
  const {destinations,...stats} = rerank(pool,votes,cue,mode,policy);
  if (!destinations) return {...info,...stats};
  output.foreground_forecast = {...prior,destinations};
  return {...info,...stats,prior:prior.destinations,top_changed:destinations[0].app_id !== prior.destinations[0].app_id};
}
