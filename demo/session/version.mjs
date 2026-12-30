import { recordKey } from '../shared/identity.mjs';
import { publicContext } from '../observation/public.mjs';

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

export function compareVersions(old, version) {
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
