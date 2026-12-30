import { inScope } from '../observation/activity.mjs';
import { reconcile } from './hypotheses.mjs';

// One pointer into the already checked bank, not a second memory store.
// An old goal may explain a handoff even though its old action cannot resume.
export function previousGoal(turn, ctx) {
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

function selectGoal(turn, ctx, rows, review, fresh) {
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
}

// Only observations can bind state. Keep at most a reference to one
// description for the next prompt, and recheck every retained intent.
export function settle(turn, ctx, objects, local, packet, review) {
  const fresh = review?.proposal && !review.invalidSemantic;
  const rows = fresh || ctx.directives || ctx.omitted
    ? reconcile(turn, ctx, objects, fresh ? packet : null, review) : local;
  selectGoal(turn, ctx, rows, review, fresh);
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
}
