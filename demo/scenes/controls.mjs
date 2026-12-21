export const foreground = frame => frame.context.foreground_app_id;
export const activeAction = frame => (frame.action?.app_id === foreground(frame) ? frame.action : null);
export const inView = (ctx, action) =>
  ctx.options.find(
    c =>
      c.target_id === action?.target_id &&
      c.type === action.type &&
      c.object_id === action.object_id &&
      c.operation === action.operation
  );
export const focus = (ctx, choice) => ctx.v?.entities[choice?.entity_ref];
export const phases = {
  search_suggestions: '搜索建议',
  browsing_results: '浏览结果',
  refined_results: '筛选后浏览',
  comparing_routes: '比较出行方案',
  selecting_mode: '查看出行方式',
  reviewing_details: '查看详情'
};

export function phase(ctx) {
  const ops = new Set(ctx.options.map(c => c.operation));
  const prev = ctx.prefix.at(-2)?.current_view;
  const a = ctx.last.action;
  const priorOp =
    prev && prev.app_id === a?.app_id && prev.id === a.view && prev.window === a.window
      ? prev.targets[a.target_id]?.operation
      : null;
  if (ops.has('route_option')) return priorOp === 'route_option' ? 'comparing_routes' : 'selecting_mode';
  if (ops.has('open_video')) return priorOp === 'filter' ? 'refined_results' : 'browsing_results';
  if (ops.has('search') && (ops.has('open_place') || ops.has('suggestion'))) return 'search_suggestions';
  if (ops.has('view_routes') && ops.has('open_share_panel')) return 'reviewing_details';
  return null;
}

// 页面适配产生可选路径，模型判断是否发生，允许无后续任务。
// 这里的业务规则只读取已出现的操作能力和任务来源，不读取测试样例 ID 或标注。
export function branches(options, events, foreground) {
  const byOperation = {
    view_routes: ['route_planning', '比较路线和出行方式', foreground],
    open_share_panel: ['chat', '转入新会话沟通分享的内容', null],
    submit_order: ['payment', '选择支付方式并完成付款', null],
    edit_address: ['address_selection', '维护收货地址', foreground],
    join_conference: ['video_call', '进入会议并参加通话', null],
    open_conversation: ['chat', '继续对话', foreground]
  };
  const prior = events.slice(0, -1);
  const items = [];
  for (const c of options) {
    const rule = Object.hasOwn(byOperation, c.operation) && byOperation[c.operation];
    if (rule) items.push({ via: c.key, type: rule[0], transition: 'new', goal: rule[1], app_id: rule[2] });
    if (c.operation !== 'open_share_panel' && c.operation !== 'select_address') continue;
    for (const e of prior) {
      if (c.operation === 'open_share_panel' && e.conversation_ref)
        items.push({
          via: c.key,
          type: 'group_chat',
          transition: 'resume',
          seq: e.seq,
          app_id: e.app_id,
          goal: '恢复之前的群聊继续沟通'
        });
      if (c.operation === 'select_address' && /订单|结算/.test(e.fact))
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

// Accept a learned step only if the resulting controls confirm the transition.
export function observedTransition(selected, control, action, view) {
  if (
    !['search', 'plan_route', 'browse'].includes(selected) ||
    !action.region ||
    control.label !== action.label ||
    !Object.values(view.entities).some(e => e.name === action.region)
  )
    return false;
  const nextOps = Object.values(view.targets).map(t => t.operation);
  if (selected === 'plan_route' && !nextOps.includes('route_option')) return false;
  if (selected === 'search' && !nextOps.includes('open_video') && !nextOps.includes('open_place')) return false;
  if (selected === 'browse' && (!nextOps.includes('view_routes') || !view.page?.includes('详情'))) return false;
  return true;
}
