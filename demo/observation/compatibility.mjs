// Compatibility for existing branch IDs, archived memory rows.
// V10's online proposal uses next.{via,transition,type,seq,evidence} instead.
import { requestedVerb } from '../shared/capabilities.mjs';

// Anonymous V8 summaries lack a provider/build scope. Keep their original
// compatibility check. New summaries must name a provider, build, page and operation.
export function matchesContext(row, ctx, link) {
  if (!ctx.v || ['app_id','app_build','page'].some(k => row[k] != null && row[k] !== ctx.v[k])) return false;
  if (row.app_id && row.app_build && row.page && row.operation)
    return ctx.options.some(c => c.operation === row.operation && c.type === 'tap');
  if (!link || row.scope !== 'group_place_details') return false;
  const controls = ctx.options.filter(c => c.entity_ref === link.ref && c.type === 'tap');
  return controls.some(c => requestedVerb(c) === 'navigate') && (row.source === 'personal_L2' ||
    controls.some(c => row.operation ? c.operation === row.operation : requestedVerb(c) === 'share'));
}

// Legacy task vocabulary is a projection of possible transitions, never an observed goal.
// A fresh state is built per observation and shared by its request and
// validation views. Keep lazy branch data out of both serialized objects.
const byObservation = new WeakMap();
export function branchesFor({ state, options, last, sources }) {
  let rows = byObservation.get(state);
  if (!rows) {
    rows = legacyBranches(options, state.trajectory, last.context.foreground_app_id)
      .filter(b => b.transition !== 'resume' || sources.has(b.seq));
    byObservation.set(state, rows);
  }
  return rows;
}

function legacyBranches(options, trajectory, foreground) {
  const byOperation = {
    view_routes: ['route_planning', foreground],
    open_share_panel: ['chat', null],
    submit_order: ['payment', null],
    edit_address: ['address_selection', foreground],
    join_conference: ['video_call', null],
    open_conversation: ['chat', foreground]
  };
  const prior = trajectory.slice(0, -1);
  const items = [];
  for (const c of options) {
    const verb = requestedVerb(c);
    const key = verb === 'share' ? 'open_share_panel' : verb === 'navigate' ? 'view_routes' : c.operation;
    const rule = Object.hasOwn(byOperation, key) && byOperation[key];
    if (rule) items.push({ via: c.key, type: rule[0], transition: 'new', app_id: rule[1] });
    if (verb !== 'share' && c.operation !== 'select_address') continue;
    for (const { event: e, page } of prior) {
      if (verb === 'share' && e.conversation_ref) {
        const group = /群(?:聊)?$/.test(page);
        items.push({
          via: c.key,
          type: group ? 'group_chat' : 'chat',
          transition: 'resume',
          seq: e.seq,
          app_id: e.app_id
        });
      }
      if (c.operation === 'select_address' && e.has_order)
        items.push({
          via: c.key,
          type: 'product_purchase',
          transition: 'resume',
          seq: e.seq,
          app_id: e.app_id
        });
    }
  }
  return items.map((b, i) => ({ key: 'b' + (i + 1), ...b }));
}
