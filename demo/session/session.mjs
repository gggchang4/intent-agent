import { compareVersions } from './version.mjs';
import { applyVetoes, bindings } from './directives.mjs';
import { reconcile } from './hypotheses.mjs';
import { previousGoal, settle } from './continuity.mjs';

// State belongs to one live stream, never to a process-wide map keyed by
// user-controlled session IDs. An independent predict() has no implicit history.
const sessions = new WeakMap();
export function createPredictionSession() {
  const handle = Object.freeze({
    reset() { sessions.set(handle, {}); },
    inspect() {
      const { state } = sessions.get(handle);
      return state ? structuredClone(report(state)) : null;
    }
  });
  handle.reset();
  return handle;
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

function newTurn(version, prior, change) {
  if (change === 'append' || change === 'repeat') {
    return { ...structuredClone(prior), version, changes: [] };
  }
  const changes = change === 'rebuild'
    ? prior.bank.map(h => ({ id: h.id, status: 'expired', reason: 'prefix_changed' })) : [];
  return { version, bank: [], serial: 0, considered: -1, goalId: null, vetoes: new Map(), scene: null, changes };
}

export function beginTurn(ctx, handle, forecastOnly = false) {
  if (handle != null && !sessions.has(handle)) throw Error('需要 createPredictionSession() 返回的会话');
  if (!ctx.structured) {
    if (handle && !forecastOnly) handle.reset();
    return null;
  }
  const slot = handle ? sessions.get(handle) : {};
  const version = ctx.version;
  const change = compareVersions(slot.state?.version, version);
  if (change === 'stale') return { current: () => false };
  if (forecastOnly && change === 'repeat') return null;
  const turn = newTurn(version, slot.state, change);
  const objects = bindings(ctx);
  const initial = ctx.providedEvidence
    ? { ...ctx, directives: applyVetoes(turn.vetoes, objects, ctx) } : ctx;
  const local = reconcile(turn, initial, objects);

  // Publish local cancellations synchronously. A later request may claim this
  // slot before the provider returns, or reset() may replace the whole slot.
  const ticket = Symbol();
  const current = () => (!handle || sessions.get(handle) === slot) && slot.ticket === ticket;
  slot.ticket = ticket;
  if (handle) slot.state = structuredClone(turn);
  return {
    current,
    previous: previousGoal(turn, ctx),
    directives: initial.directives,
    checkDirectives(directives) {
      if (ctx.providedEvidence || !current()) return directives;
      return applyVetoes(turn.vetoes, objects, { ...ctx, directives });
    },
    finish(packet, review, checked = initial) {
      if (!current()) return false;
      settle(turn, checked, objects, local, packet, review);
      if (!current()) return false;
      if (handle) slot.state = structuredClone(turn);
      return true;
    }
  };
}
