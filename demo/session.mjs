import { recordKey } from './identity.mjs';
import { publicContext } from './model-input.mjs';
import { applyVetoes, reconcile } from './hypotheses.mjs';
import { textPermitted } from './description.mjs';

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
      scene: structuredClone(turn.scene), vetoes: structuredClone(turn.vetoes), report: structuredClone(report(turn)) });
    return true;
  }
  if (ctx.providedEvidence) applyVetoes(turn, ctx);
  const local = reconcile(turn, ctx);
  slot.ticket = ticket;
  publish();
  return {
    current,
    checkDirectives() {
      if (!ctx.providedEvidence && current()) applyVetoes(turn, ctx);
    },
    finish(packet, review) {
      if (!current()) return false;
      // Apply independent request readings (including withdrawals) even on
      // provider failure. No model-proposed fact or action is cached.
      const fresh = review?.proposal && !review.invalidSemantic;
      const rows = fresh || ctx.directives || ctx.omitted ? reconcile(turn, ctx, fresh ? packet : null, review) : local;
      if (fresh) {
        if (packet.current_task) {
          const { task_type, stage, evidence, description } = packet.current_task;
          turn.scene = { origin: ctx.state.facts.get(ctx.last.seq).origin, task_type, stage, evidence, description };
        } else if (!review.issues.includes('scene')) turn.scene = null;
      } else if (!review) {
        packet.user_intents = rows;
        if (turn.scene) {
          const { task_type, stage, evidence } = turn.scene;
          packet.current_task = { id: 't' + ctx.state.activity.start, task_type, stage, evidence,
            description: textPermitted(ctx) ? turn.scene.description : null,
            app_id: ctx.state.current.app_status === 'identified' ? ctx.state.current.app_id : null,
            app: null, object: null, source_task_id: null };
        }
      }
      return publish();
    }
  };
}
