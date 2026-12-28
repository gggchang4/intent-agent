import { hasForeground, outputVersion, withinWindow } from './snapshot.mjs';
import { components, primaryIntent } from './intents.mjs';
import { validKey } from './identity.mjs';
import { engineVersion, coreText, noDescription } from './output.mjs';
import { appIdentifier } from './app-catalog.mjs';
import { isApp } from './app-visits.mjs';
import { expanded } from './vocabulary.mjs';
import { displayText } from './display-text.mjs';

const text = v => typeof v === 'string' && !!v.trim();
const ordinal = n => Number.isSafeInteger(n) && n >= 0;
const empty = ['pending', 'failed', 'insufficient'];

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

function ordered(rows) {
  check(Array.isArray(rows) && rows.length <= 3);
  return Array.from(rows);
}

// Only controlled fields participate in the decision. Never derive an action,
// destination, confidence, permission or memory record from the prose below.
function project({ scene, intent, next_app }, current) {
  check(scene && intent && next_app);
  const { task_type, stage } = scene;
  check((task_type === null || expanded.tasks.has(task_type)) && (stage === null || expanded.stages.has(stage)));
  check(task_type && stage ? scene.status === 'available' :
    task_type || stage ? scene.status === 'partial' : empty.includes(scene.status));

  const goals = ordered(intent.candidates).map(row => {
    const fields = components(row);
    check(fields && ['inferred', 'supported'].includes(row.support) &&
      !Object.hasOwn(row, 'rank') && !Object.hasOwn(row, 'id') && row.target !== null);
    const { action, object_type, target } = fields;
    return { action, object_type, ...(target && { target }), support: row.support };
  });
  const primary = primaryIntent({ user_intents: goals });
  const primary_rank = primary ? goals.indexOf(primary) + 1 : null;
  check(intent.primary_rank === primary_rank);
  check(primary_rank ? intent.status === 'available' :
    goals.length ? intent.status === 'candidates' : empty.includes(intent.status));

  const app_ids = ordered(next_app.app_ids);
  check(new Set(app_ids).size === app_ids.length && app_ids.every(id =>
    isApp(current) && appIdentifier(id) && id !== current.trim()));
  check(app_ids.length ? next_app.status === 'available' : next_app.status === 'failed' ||
    next_app.status === (isApp(current) ? 'no_candidates' : 'unknown_foreground'));
  return {
    scene: { status: scene.status, task_type, stage },
    intent: { status: intent.status, primary_rank, candidates: goals },
    next_app: { status: next_app.status, app_ids }
  };
}

// Rebuild and freeze even after a JSON round trip. Filtering cannot promote
// a surviving candidate, renumber it or expose removed text in the summary.
function withContext(result, source) {
  const { scene, intent, next_app } = result.semantic ?? result;
  check(source?.trust === 'untrusted' && Array.isArray(source.candidates) &&
    source.candidates.length <= intent.candidates.length &&
    [source.scene, source.intent, source.next_app].every(value => value === null || text(value)));
  const candidates = [];
  let previous = 0;
  for (const row of source.candidates) {
    check(ordinal(row?.rank) && row.rank > previous && row.rank <= intent.candidates.length && text(row.description));
    previous = row.rank;
    const description = displayText(row.description);
    if (description) candidates.push(Object.freeze({ rank: row.rank, description }));
  }
  // A verified primary has its own sentence. An omitted lower-ranked
  // candidate cannot suppress it or replace it. A tie needs the whole set.
  const primary = candidates.find(row => row.rank === intent.primary_rank);
  const summary = intent.primary_rank ? primary?.description === source.intent
    : candidates.length && candidates.length === intent.candidates.length;
  const context = Object.freeze({
    trust: 'untrusted',
    scene: empty.includes(scene.status) ? null : displayText(source.scene),
    intent: summary ? displayText(source.intent) : null,
    candidates: Object.freeze(candidates),
    next_app: next_app.status === 'available' ? displayText(source.next_app) : null
  });
  return Object.defineProperty(result, 'context', { enumerable: true, value: context });
}

// Rank is positional. Restore it only on display rows so removing unsafe
// descriptions cannot change which decision a surviving sentence belongs to.
export function toAgent2(packet) {
  checkVersion(packet);
  const { session, through_seq, revision, as_of, observed, scene, intent, next_app } = packet;
  check(observed);
  checkOrigin(observed);
  const { view, foreground_app_id, account_scope } = observed;
  const meta = { schema_version: outputVersion, engine_version: engineVersion, session, through_seq, revision, as_of, view,
    foreground_app_id, ...(account_scope && { account_scope }),
    ...(packet.observation_id && { observation_id: packet.observation_id }),
    ...(packet.superseded && { superseded: true }) };
  const cited = refs => Array.isArray(refs) && refs.length > 0 && refs.length <= 32 &&
    Array.from(refs).every(seq => ordinal(seq) && seq <= through_seq);
  check([scene, intent, next_app].every(item => text(item?.description)));
  check(!(scene.task_type || scene.stage) || cited(scene.evidence));
  check(ordinal(next_app.candidate_count) &&
    (next_app.status !== 'available' || hasForeground(packet)));
  const semantic = project(packet, foreground_app_id);
  const rows = intent.candidates.flatMap((row, i) => {
    const rank = i + 1;
    const main = rank === intent.primary_rank;
    check(cited(row.evidence) && (main ? !Object.hasOwn(row, 'description') : text(row.description)));
    const description = main ? intent.description : row.description;
    return description === noDescription ? [] : [{ rank, description }];
  });
  return withContext({ meta, semantic }, {
    trust: 'untrusted', ...coreText(packet), candidates: meta.superseded ? [] : rows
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
