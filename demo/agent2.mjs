import { hasForeground, outputVersion, withinWindow } from './delivery/snapshot.mjs';
import { components } from './prediction/intents.mjs';
import { validKey } from './shared/identity.mjs';
import { engineVersion, coreText } from './delivery/output.mjs';
import { appIdentifier } from './forecast/catalog.mjs';
import { isApp } from './observation/visits.mjs';
import { expanded } from './shared/vocabulary.mjs';
import { displayText } from './delivery/display-text.mjs';

const text = v => typeof v === 'string' && !!v.trim();
const ordinal = n => Number.isSafeInteger(n) && n >= 0;
const statuses = new Set(['available', 'candidates', 'partial', 'pending', 'failed', 'insufficient']);
const status = row => statuses.has(row?.status) ? row.status : 'insufficient';

function check(valid) {
  if (!valid) throw Error('需要有效的 Agent 1 三项预测快照');
}

function checkVersion(v) {
  check(v?.schema_version === outputVersion && v.engine_version === engineVersion && text(v.session) &&
    ordinal(v.through_seq) && ordinal(v.revision) && text(v.as_of) && Number.isFinite(Date.parse(v.as_of)) &&
    (v.observation_id === undefined || validKey(v.observation_id)) &&
    (v.superseded === undefined || typeof v.superseded === 'boolean'));
}

function checkOrigin({ view, foreground_app_id, account_scope }) {
  check((view === null || text(view)) && (foreground_app_id === null || text(foreground_app_id)) &&
    (account_scope === undefined || validKey(account_scope)));
}

// Keep only typed diagnostics. Nothing here decides whether prose is present,
// designates it as trusted, or authorizes an operation.
function project({ scene, intent, next_app }, current) {
  const task_type = expanded.tasks.has(scene?.task_type) ? scene.task_type : null;
  const stage = expanded.stages.has(scene?.stage) ? scene.stage : null;
  const rows = Array.isArray(intent?.candidates) ? intent.candidates : [];
  const candidates = rows.map(row => {
    const fields = components(row);
    if (!fields || !['inferred', 'supported'].includes(row.support)) return {};
    const { action, object_type, target } = fields;
    return { action, object_type, ...(target && { target }), support: row.support };
  });
  const rank = intent?.primary_rank;
  const primary_rank = ordinal(rank) && rank > 0 && rank <= candidates.length ? rank : null;
  check(Array.isArray(next_app?.app_ids) && next_app.app_ids.length <= 3);
  const app_ids = Array.from(next_app.app_ids);
  check(new Set(app_ids).size === app_ids.length && app_ids.every(id =>
    isApp(current) && appIdentifier(id) && id !== current.trim()));
  check(app_ids.length ? next_app.status === 'available' : next_app.status === 'failed' ||
    next_app.status === (isApp(current) ? 'no_candidates' : 'unknown_foreground'));
  return {
    scene: { status: status(scene), task_type, stage },
    intent: { status: status(intent), primary_rank, candidates },
    next_app: { status: next_app.status, app_ids }
  };
}

// Recheck the text itself after transport. A damaged optional breakdown
// cannot replace, inject into, or suppress either independent head.
function withContext(result, source) {
  check(source?.trust === 'untrusted');
  const intent = displayText(source.intent);
  const parts = Array.isArray(source.candidates) ? source.candidates.map(c => c?.description) : [];
  const separate = parts.length > 1 && parts.every(text) && parts.join('\n') === intent;
  const goals = intent ? (separate ? parts : [intent]) : [];
  const context = Object.freeze({
    trust: 'untrusted',
    scene: displayText(source.scene),
    intent,
    candidates: Object.freeze(goals.map((description, i) => Object.freeze({ rank: i + 1, description }))),
    next_app: (result.semantic ?? result).next_app.status === 'available' ? displayText(source.next_app) : null
  });
  return Object.defineProperty(result, 'context', { enumerable: true, value: context });
}

export function toAgent2(packet) {
  checkVersion(packet);
  const { session, through_seq, revision, as_of, observed, intent, next_app } = packet;
  check(observed);
  checkOrigin(observed);
  const { view, foreground_app_id, account_scope } = observed;
  const meta = { schema_version: outputVersion, engine_version: engineVersion, session, through_seq, revision, as_of, view,
    foreground_app_id, ...(account_scope && { account_scope }),
    ...(packet.observation_id && { observation_id: packet.observation_id }),
    ...(packet.superseded && { superseded: true }) };
  check(ordinal(next_app?.candidate_count) &&
    (next_app.status !== 'available' || hasForeground(packet)));
  const semantic = project(packet, foreground_app_id);
  return withContext({ meta, semantic }, {
    trust: 'untrusted', ...coreText(packet), candidates: intent?.candidates
  });
}

// Recheck the active account, observation, revision and local deadline at use.
export function readAgent2(envelope, latest, gate) {
  const { meta, semantic } = envelope ?? {};
  if (!semantic) return null;
  try {
    checkVersion(meta);
    checkOrigin(meta);
    const { view, foreground_app_id, account_scope } = meta;
    const observed = { view, foreground_app_id, account_scope };
    if (!withinWindow({ ...meta, observed }, latest, gate)) return null;
    return withContext(project(semantic, foreground_app_id), envelope.context);
  } catch {
    return null;
  }
}
