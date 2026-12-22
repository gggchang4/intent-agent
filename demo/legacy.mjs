// Compatibility for existing branch IDs, archived memory rows and display strings.
// V10's online proposal uses next.{via,transition,type,seq,evidence} instead.
import { requestedVerb } from './capabilities.mjs';
import { labels } from './vocabulary.mjs';

export function displayGoal(type, stage, resume) {
  if (type === 'other') return null;
  if (type === 'place_lookup' && stage === 'details') return '查看地点详情';
  if (type === 'share_location' && resume === 'group_chat') return '把位置分享回原群聊';
  return labels[type];
}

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
export function legacyBranches(options, trajectory, foreground) {
  const byOperation = {
    view_routes: ['route_planning', '比较路线和出行方式', foreground],
    open_share_panel: ['chat', '转入新会话沟通分享的内容', null],
    submit_order: ['payment', '选择支付方式并完成付款', null],
    edit_address: ['address_selection', '维护收货地址', foreground],
    join_conference: ['video_call', '进入会议并参加通话', null],
    open_conversation: ['chat', '继续对话', foreground]
  };
  const prior = trajectory.slice(0, -1);
  const items = [];
  for (const c of options) {
    const verb = requestedVerb(c);
    const key = verb === 'share' ? 'open_share_panel' : verb === 'navigate' ? 'view_routes' : c.operation;
    const rule = Object.hasOwn(byOperation, key) && byOperation[key];
    if (rule) items.push({ via: c.key, type: rule[0], transition: 'new', goal: rule[1], app_id: rule[2] });
    if (verb !== 'share' && c.operation !== 'select_address') continue;
    for (const { event: e, page } of prior) {
      if (verb === 'share' && e.conversation_ref) {
        const group = /群(?:聊)?$/.test(page);
        items.push({
          via: c.key,
          type: group ? 'group_chat' : 'chat',
          transition: 'resume',
          seq: e.seq,
          app_id: e.app_id,
          goal: '恢复之前的会话继续沟通'
        });
      }
      if (c.operation === 'select_address' && e.has_order)
        items.push({
          via: c.key,
          type: 'product_purchase',
          transition: 'resume',
          seq: e.seq,
          app_id: e.app_id,
          goal: '恢复先前的订单确认流程'
        });
    }
  }
  return items.map((b, i) => ({ key: 'b' + (i + 1), ...b }));
}
