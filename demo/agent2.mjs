import { hasAppDestinations, hasBehavior, hasForeground, withinWindow } from './snapshot.mjs';
import { components, primaryIntent } from './intents.mjs';
import { packetScope } from './identity.mjs';
import { displayGoal } from './legacy.mjs';
import { expanded, projectState } from './semantic-options.mjs';
const {intents,stages,tasks}=expanded;

const text = v => typeof v === 'string' && v.trim() ? v : null;
const code = v => text(v) && /^[a-z][a-z0-9_]{0,63}$/.test(v) ? v : null;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const unique = rows => [...new Map(rows.map(row => [JSON.stringify(row),row])).values()];

function currentTask(task) {
  if (!tasks.has(task?.task_type)) return null;
  const type = task.task_type;
  const stage = stages.has(task.stage) ? task.stage : null;
  // The model's goal, why and micro_scene may quote memory or page content.
  return {type, stage, goal:displayGoal(type, stage)};
}

function legacyIntent(packet) {
  const first = primaryIntent(packet);
  const type = first?.intent_type;
  if (!intents.has(type)) return null;
  const resume = first.id && packet.next_tasks.find(t =>
    t.intent_id === first.id && t.transition === 'resume');
  return {type, goal:displayGoal(type, null, resume?.task_type)};
}

function projectIntents(packet, actions, entities) {
  const fields = [];
  for (const row of packet.user_intents?.slice(0, 3) ?? []) {
    const parts = components(row);
    if (!parts) continue;
    const action_ranks = packet.next_actions.filter(a => a.intent_ids?.includes(row.id))
      .map(a => actions.byId.get(a.id)).filter(Boolean);
    const support = ['supported', 'inferred'].includes(row.support) && row.evidence?.length
      ? row.support : 'insufficient';
    fields.push({ ...parts, object_rank:entities.get(row.object_id) ?? null, support, action_ranks:unique(action_ranks) });
  }
  return fields;
}

function scene({observed, scene}) {
  const records = observed.ongoing;
  const ongoing = Array.isArray(records) && records.every(a => code(a?.type))
    ? unique(records.map(a => ({app_id:text(a.app_id), type:a.type, status:code(a.status)}))) : null;
  return {foreground_app_id:text(observed.foreground_app_id), page:text(observed.page),
    phase:code(scene?.phase?.type), interaction:code(scene?.interaction), ongoing};
}

// Keep the first semantic occurrence. Rebind every source ID, including
// duplicates, to a one-based position in the projected list.
function references(rows, project) {
  const items = [], positions = new Map(), byId = new Map();
  for (const row of rows) {
    const item = project(row);
    const key = JSON.stringify(item);
    if (!positions.has(key)) positions.set(key, items.push(item));
    if (row.id != null) byId.set(row.id, positions.get(key));
  }
  return {items, byId};
}

function taskLinks(rows, actions, suspended) {
  const links = [];
  for (const row of rows) {
    const via = actions.byId.get(row.via_action_id);
    const resume = suspended.byId.get(row.resume_task_id);
    if (!['new','resume'].includes(row.transition)) continue;
    if (row.via_action_id != null && !via) continue;
    if (row.transition === 'resume' && !resume) continue;
    const link = {type:tasks.has(row.task_type) ? row.task_type : null,
      app_id:text(row.app_id), transition:row.transition, via_action_rank:via ?? null};
    if (row.transition === 'resume') link.resume_rank = resume;
    links.push(link);
  }
  return unique(links);
}

function timingOf({timing, age_ms}) {
  if (!timing || timing.given_next_in_session !== true || !nonnegative(age_ms) ||
      timing.age_ms !== age_ms || !nonnegative(timing.median_remaining_ms) ||
      !Array.isArray(timing.cdf) || !timing.cdf.length) return null;
  const cdf = [];
  for (const point of timing.cdf) {
    if (!point || !Number.isFinite(point.seconds) || point.seconds <= (cdf.at(-1)?.seconds ?? 0) ||
        !Number.isFinite(point.probability) || point.probability < (cdf.at(-1)?.probability ?? 0) ||
        point.probability > 1) return null;
    cdf.push({seconds:point.seconds, probability:point.probability});
  }
  return {median_remaining_ms:timing.median_remaining_ms, cdf};
}

const destination = ({app_id, rank_weight}) => ({app_id, rank_weight});
function appForecast(packet) {
  if (!hasForeground(packet)) return null;
  const f = packet.foreground_forecast;
  // The outside nomination has its own denominator, even if the app is also in the top three.
  return {given_next_in_session:true, candidate_count:nonnegative(f.candidate_count) ? f.candidate_count : null,
    destinations:f.destinations.map(destination), outside:f.outside ? destination(f.outside) : null,
    age_ms:nonnegative(f.age_ms) ? f.age_ms : null, timing:timingOf(f)};
}

// Accept the final predict().output or forecast() packet. Keep transport
// identity separate from the only content intended for a downstream model.
export function toAgent2(packet) {
  if (packet?.schema_version !== 1 || !packet.observed || !text(packet.session) ||
      !Number.isSafeInteger(packet.through_seq) || !nonnegative(packet.revision) ||
      !Array.isArray(packet.next_actions) || !Array.isArray(packet.next_tasks) ||
      !['abstained','ranked'].includes(packet.prediction_status)) throw Error('需要有效的 Agent 1 预测快照');
  const {schema_version, session, through_seq, revision, observed, prediction_status} = packet;
  const meta = {version:1, schema_version, session, through_seq, revision,
    as_of:text(packet.as_of), view:text(observed.view), prediction_status};
  const scope = packetScope(packet);
  if (scope) meta.account_scope = scope;
  const ranked = prediction_status === 'ranked';
  const suspended = references(packet.suspended_tasks ?? [], t =>
    ({type:tasks.has(t.task_type) ? t.task_type : null, app_id:text(t.app_id)}));
  const entities = new Map();
  for (const row of packet.user_intents ?? []) {
    if (components(row) && row.object_id && !entities.has(row.object_id)) entities.set(row.object_id, entities.size + 1);
  }
  const actions = references(ranked ? packet.next_actions : [], a => ({
    type:code(a.type), operation:code(a.operation), expected_foreground_app_id:text(a.expected_foreground_app_id),
    ...(entities.has(a.object_id) && {object_rank:entities.get(a.object_id)})
  }));
  const links = rows => ranked ? taskLinks(rows, actions, suspended) : [];
  const next = links(packet.next_tasks);
  const conditional = links(packet.conditional_tasks ?? []).filter(link =>
    !next.some(primary => JSON.stringify(primary) === JSON.stringify(link)));
  const semantic = {
    scene:scene(packet), current_task:currentTask(packet.current_task), intent:legacyIntent(packet),
    suspended_tasks:suspended.items,
    next_behavior:hasBehavior(packet) ? code(packet.next_behavior.type) : null,
    next_actions:actions.items, next_tasks:next,
    conditional_tasks:conditional, app_forecast:appForecast(packet)
  };
  // Model ranks use ordinal weights. Keep provenance out of the model input.
  const progress = packet.progress;
  if (progress && (progress.active === null || nonnegative(progress.active)) &&
      Array.isArray(progress.suspended) && progress.suspended.every(nonnegative)) {
    semantic.progress = { active: progress.active, suspended: [...progress.suspended] };
  }
  const candidates = projectIntents(packet, actions, entities);
  if (candidates.length) semantic.intent_candidates = candidates;
  projectState(semantic,packet.semantic_state);
  const f = packet.foreground_forecast, source = f?.rank_source;
  if ((semantic.app_forecast ? ['model','fallback','single'].includes(source) : source === 'none') &&
      f.weight_kind === (source === 'model' ? 'ordinal' : 'statistical')) {
    meta.app_rank_source = source;
    meta.app_weight_kind = f.weight_kind;
  }
  return {meta, semantic};
}

// The caller supplies its latest frame and its own monotonic deadline at consumption time.
export function readAgent2(envelope, latest, gate) {
  const {meta, semantic} = envelope ?? {};
  if (meta?.version !== 1 || !semantic?.scene) return null;
  const observed = {view:meta.view, foreground_app_id:semantic.scene.foreground_app_id, account_scope:meta.account_scope};
  if (!withinWindow({...meta, observed}, latest, gate)) return null;
  // Suppress a stale desktop forecast independently of valid task/action data.
  if (semantic.app_forecast && !hasAppDestinations(semantic.app_forecast, observed.foreground_app_id))
    return {...semantic, app_forecast:null};
  return semantic;
}
