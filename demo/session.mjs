import { recordKey } from './identity.mjs';
import { publicContext } from './observation/public.mjs';
import { applyVetoes, reconcile } from './hypotheses.mjs';
import { inScope } from './observation/activity.mjs';

// State belongs to one live stream, never to a process-wide map keyed by
// user-controlled session IDs. An independent predict() has no implicit history.
const sessions = new WeakMap();
export function createPredictionSession() {
  const handle = Object.freeze({
    reset() { sessions.set(handle, {}); },
    inspect() { return structuredClone(sessions.get(handle).report ?? null); }
  });
  handle.reset();
  return handle;
}

// Bind the whole available prefix, not just the last frame. No auxiliary
// annotations, raw object identifiers or model text are stored in the cursor.
export function versionOf(ctx) {
  const rows = ctx.prefix.map(f => {
    const a = f.action, v = f.current_view;
    const controls = Object.entries(v.targets).map(([k, t]) =>
      [k, t.actions, t.label, t.operation, t.entity_ref, t.behavior, t.recipient_type]);
    const key = recordKey(f.seq, f.revision, f.event_at, f.available_at, f.ui,
      publicContext(f.context, false), f.context.task_ref, f.context.personalization,
      a && [a.type, a.app_id, a.region, a.label, a.task_ref, a.object_ref, a.order_ref, a.media_ref,
        a.name_ref, a.conversation_ref, a.target_id, a.match, a.view, a.window, a.composing,
        ...(a.sensitive === true || a.password === true ? ['sensitive'] : [])],
      ctx.state.facts.get(f.seq).screen, v.app, Object.keys(v.entities), controls, f.system_actions);
    return { seq: f.seq, revision: f.revision, key };
  });
  const scope = recordKey(ctx.last.session, ctx.last.context.user_ref ?? null, ctx.allowHistory);
  return { scope, rows, id: recordKey(scope, rows) };
}

function report(turn) {
  const { bank, version, changes } = turn;
  return {
    through_seq: version.rows.at(-1).seq, observation_id: version.id,
    hypotheses: bank.map(h => ({
      id: h.id, activity: h.activity, thread: h.thread, action: h.action, object_type: h.object_type,
      target: h.target, object_id: h.currentObject ?? null, status: h.status, reason: h.reason,
      support: h.effective ?? h.support, rank: h.rank, evidence: h.evidence, conflicts: h.conflicts
    })),
    changes
  };
}

function compare(old, version) {
  if (!old || old.scope !== version.scope) return 'reset';
  if (old.id === version.id) return 'repeat';
  const last = version.rows.at(-1), prior = old.rows.at(-1);
  if (last.seq < prior.seq || (last.seq === prior.seq && last.revision < prior.revision)) return 'stale';
  const bySeq = new Map(version.rows.map(row => [row.seq, row]));
  for (const row of old.rows) {
    const fresh = bySeq.get(row.seq);
    if (fresh && fresh.revision < row.revision) return 'stale';
  }
  // A gap, truncation or changed historical input invalidates inferences
  // conditioned on that prefix, even if the model did not explicitly cite it.
  return old.rows.every((row, i) => row.key === version.rows[i]?.key) ? 'append' : 'rebuild';
}

// One pointer into the already checked bank, not a second memory store.
// An old goal may explain a handoff even though its old action cannot resume.
function previousGoal(turn, ctx) {
  const { activity, trajectory, facts } = ctx.state;
  const seq = turn.considered;
  // This lives entirely inside the identical observed prefix. Personalization
  // controls external history, never the availability of a current-session
  // observation. A change of that policy invalidates the whole cursor.
  if (!turn.goalId || !activity || ctx.requestInput ||
      facts.get(ctx.last.seq).origin <= seq) return null;
  const h = turn.bank.find(item => item.id === turn.goalId);
  if (!h?.description || h.conflicts.length ||
      !(h.status === 'active' || (h.reason === 'activity_changed' && !h.binding)) ||
      !inScope(activity, h.evidence)) return null;
  if (trajectory.some(t => t.event.seq > seq && (t.discontinuity || t.delta?.content === 'gap' ||
      t.event.kind === 'instruction' || !ctx.liveEvents.has(t.event.seq)))) return null;
  return { trust: 'untrusted', through_seq: seq, description: h.description, evidence: [...h.evidence] };
}

export function beginTurn(ctx, handle, forecastOnly = false) {
  if (handle != null && !sessions.has(handle)) throw Error('需要 createPredictionSession() 返回的会话');
  if (!ctx.structured) {
    if (handle && !forecastOnly) handle.reset();
    return null;
  }
  const slot = handle ? sessions.get(handle) : {};
  const version = ctx.version;
  const change = compare(slot.version, version);
  if (change === 'stale') return { current: () => false };
  if (forecastOnly && change === 'repeat') return null;
  const keep = change === 'append' || change === 'repeat';
  const turn = {
    version, bank: keep ? structuredClone(slot.bank) : [], serial: keep ? slot.serial : 0,
    considered: keep ? slot.considered : -1,
    goalId: keep ? slot.goalId : null,
    vetoes: keep ? structuredClone(slot.vetoes) : new Map(),
    scene: keep ? slot.scene : null,
    changes: change === 'rebuild' ? slot.bank.map(h => ({ id: h.id, status: 'expired', reason: 'prefix_changed' })) : []
  };
  // Claim the observation synchronously. Even if the provider fails, later
  // requests have already seen cancellations and cannot revive earlier work.
  const ticket = Symbol();
  const current = () => (!handle || sessions.get(handle) === slot) && slot.ticket === ticket;
  function publish() {
    if (!current()) return false;
    Object.assign(slot, { version, bank: structuredClone(turn.bank), serial: turn.serial, considered: turn.considered,
      goalId: turn.goalId,
      scene: structuredClone(turn.scene), vetoes: structuredClone(turn.vetoes), report: structuredClone(report(turn)) });
    return true;
  }
  const initial = ctx.providedEvidence ? { ...ctx, directives: applyVetoes(turn, ctx) } : ctx;
  const local = reconcile(turn, initial);
  slot.ticket = ticket;
  publish();
  return {
    current,
    previous: previousGoal(turn, ctx),
    directives: initial.directives,
    checkDirectives(directives) {
      if (ctx.providedEvidence || !current()) return directives;
      return applyVetoes(turn, { ...ctx, directives });
    },
    finish(packet, review, checked = initial) {
      if (!current()) return false;
      // Apply independent request readings (including withdrawals) even on
      // provider failure. No model-proposed fact or action is cached.
      const fresh = review?.proposal && !review.invalidSemantic;
      const rows = fresh || checked.directives || checked.omitted ? reconcile(turn, checked, fresh ? packet : null, review) : local;
      // Never select an arbitrary prior out of a tie or copy retained text
      // forward after a new but invalid reading.
      const goals = review?.text?.goals;
      const single = rows.length === 1 && goals?.length === 1 && rows[0].description === goals[0]
        ? rows[0] : null;
      const ambiguous = review?.conflicts?.length || review?.issues?.some(k => k.startsWith('intent'));
      if (!single || ambiguous) turn.goalId = null;
      else if (fresh && single.origin === 'current') turn.goalId = single.id;
      else if (single.id !== turn.goalId || ctx.state.facts.get(ctx.last.seq).origin > turn.considered)
        turn.goalId = null;
      if (fresh) {
        if (packet.current_task) {
          const { task_type, stage, evidence } = packet.current_task;
          turn.scene = { origin: ctx.state.facts.get(ctx.last.seq).origin, task_type, stage, evidence };
        } else if (!review.issues.includes('scene')) turn.scene = null;
      } else if (!review) {
        packet.user_intents = rows;
        if (turn.scene) {
          const { task_type, stage, evidence } = turn.scene;
          packet.current_task = { id: 't' + ctx.state.activity.start, task_type, stage, evidence,
            app_id: ctx.state.current.app_status === 'identified' ? ctx.state.current.app_id : null,
            app: null, object: null, source_task_id: null };
        }
      }
      return publish();
    }
  };
}
