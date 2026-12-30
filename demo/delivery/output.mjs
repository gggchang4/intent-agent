import { isApp } from '../observation/visits.mjs';
import { displayName as name } from '../observation/public.mjs';
import { components, primaryIntent } from '../prediction/intents.mjs';
import { packetScope } from '../shared/identity.mjs';
import { expanded, intentVerb, intentObject } from '../shared/vocabulary.mjs';
import { hasForeground, outputVersion } from './snapshot.mjs';

export const engineVersion = 11;

// Keep only the evidence needed to render the result. Do not hold on to a
// prediction session or a provider response. Never use prose to rank a candidate.
export function captureEvidence(ctx, packet, { error, issues = [], proposal, text } = {}) {
  if (ctx.structured) packet.observation_id = ctx.version.id;
  if (error === 'stale') {
    packet.superseded = true;
    packet.foreground_forecast = null;
  }
  if (issues.length) packet.invalid_fields = issues;
  if (text && !packet.superseded) packet.text = text;
  if (!packet.current_task && packet.semantic_state?.stage && proposal?.task_support !== 'insufficient' &&
      Array.isArray(proposal?.evidence) &&
      proposal.evidence.length && proposal.evidence.every(n => ctx.liveEvents.has(n)) &&
      proposal.evidence.includes(ctx.last.seq)) {
    packet.stageEvidence = { stage: packet.semantic_state.stage, evidence: [...new Set(proposal.evidence)] };
  }
  const f = packet.foreground_forecast;
  if (f?.destinations.length) {
    const names = [];
    for (const { app_id: id } of f.destinations) {
      const profile = ctx.appProfiles && Object.hasOwn(ctx.appProfiles, id) && ctx.appProfiles[id];
      const prior = ctx.prefix.findLast(r => r.current_view?.app_id === id)?.current_view;
      const apps = ctx.last.context.apps;
      const title = name(profile?.name) || name(apps && Object.hasOwn(apps, id) && apps[id]) || name(prior?.app);
      if (title && title !== id) names.push([id, title]);
    }
    if (names.length) packet.appNames = Object.fromEntries(names);
  }
  return packet;
}

// Only this turn's explicit text can be displayed. Codes in a legacy reply,
// retained hypotheses and transport errors never supply a missing sentence.
export function coreText({ scene, intent, next_app, superseded }) {
  return Object.freeze({
    scene: superseded ? null : scene?.description ?? null,
    intent: superseded ? null : intent?.description ?? null,
    next_app: !superseded && next_app.status === 'available' ? next_app.description : null
  });
}

function sceneOf(packet, status) {
  const description = packet.text?.scene ?? null;
  const task = packet.semantic_state?.task?.status === 'insufficient' ? null : packet.current_task;
  const row = task ?? packet.stageEvidence;
  const evidence = row?.evidence ?? [];
  const task_type = evidence.length && expanded.tasks.has(task?.task_type) ? task.task_type : null;
  const stage = evidence.length && expanded.stages.has(row?.stage) ? row.stage : null;
  return { status: description ? 'available' : status, description, task_type, stage, evidence: [...evidence] };
}

// Metadata can explain a row but cannot decide which words are returned.
// Match by the original text so filtered or re-ordered codes cannot shift it.
function metadata(row, packet) {
  const parts = components(row);
  const grade = parts ? row.support : packet.semantic_state?.intent?.status;
  if (!row.evidence?.length || grade === 'insufficient') return null;
  const action = parts?.action ?? intentVerb(row.intent_type);
  if (!action) return null;
  const object_type = parts?.object_type ?? intentObject(row.intent_type);
  return { action, object_type, ...(parts?.target && { target: parts.target }),
    support: grade === 'supported' ? 'supported' : 'inferred', evidence: [...row.evidence],
    ...(row.origin === 'retained' && { origin: row.origin }) };
}

function intentOf(packet, status) {
  const goals = packet.text?.goals ?? [];
  const rows = packet.user_intents ?? [];
  if (goals.length) {
    const single = goals.length === 1;
    const candidates = goals.map(description => {
      const matches = rows.filter(r => r.description === description && r.origin !== 'retained');
      const data = (matches.length === 1 && metadata(matches[0], packet)) || { evidence: [] };
      return single ? data : { ...data, description };
    });
    return { status: single ? 'available' : 'candidates', description: goals.join('\n'),
      primary_rank: single ? 1 : null, candidates };
  }
  // Older adapters can still supply code-only diagnostics for internal consumers.
  const candidates = rows.filter(r => !r.description && r.action !== 'other')
    .map(row => metadata(row, packet)).filter(Boolean);
  const primary = primaryIntent({ user_intents: candidates });
  return { status, description: null, primary_rank: primary ? candidates.indexOf(primary) + 1 : null, candidates };
}

function nextAppOf(packet) {
  const f = packet.foreground_forecast;
  const current = packet.observed.foreground_app_id;
  const app_ids = hasForeground(packet) ? f.destinations.map(r => r.app_id) : [];
  const status = packet.superseded ? 'failed' : app_ids.length ? 'available'
    : isApp(current) ? 'no_candidates' : 'unknown_foreground';
  const names = app_ids.map(id => {
    const title = packet.appNames && Object.hasOwn(packet.appNames, id) && packet.appNames[id];
    return '「' + (title || name(id) || '未命名应用') + '」';
  });
  const description = app_ids.length ? '如果本次会话继续切换应用，最可能打开' + names[0] +
    (names.length > 1 ? '，其次是' + names.slice(1).join('、') : '') + '。'
    : status === 'failed' ? '观测已过期，请以最新结果为准。'
    : status === 'unknown_foreground' ? '尚未确认当前前台应用，暂时无法预测下一应用。'
    : '当前没有其他可用的候选应用，暂时无法预测下一应用。';
  return { status, description, app_ids, candidate_count: f?.candidate_count ?? 0 };
}

// The one public contract for prepared, streaming, offline and final results.
export function present(packet, { pending = false, error } = {}) {
  const { session, through_seq: seq, revision, as_of, observed, observation_id, invalid_fields } = packet;
  const scope = packetScope(packet);
  const status = packet.superseded || error ? 'failed' : pending ? 'pending' : 'insufficient';
  return {
    schema_version: outputVersion, engine_version: engineVersion, session, through_seq: seq, revision, as_of,
    observed: { view: observed.view, foreground_app_id: observed.foreground_app_id,
      ...(scope && { account_scope: scope }) },
    ...(observation_id && { observation_id }), ...(packet.superseded && { superseded: true }),
    ...(invalid_fields && { invalid_fields: [...invalid_fields] }),
    scene: sceneOf(packet, status),
    intent: intentOf(packet, status),
    next_app: nextAppOf(packet)
  };
}
