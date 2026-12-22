import { verbs } from './vocabulary.mjs';

// Boundary between provider operations and reusable behavior categories.
// Providers can describe a new tap with a known behavior instead of adding an app rule.
export const behaviorLabels = {
  search: '提交检索',
  filter: '筛选或排序',
  open_media: '打开媒体内容',
  browse: '浏览详情',
  plan_route: '查看路线',
  mode: '切换出行方式',
  tab: '切换功能页',
  input: '输入内容',
  calculate: '执行计算',
  share: '分享',
  communicate: '沟通',
  checkout: '结算或支付',
  exit: '离开当前页',
  switch_app: '切换应用',
  scroll: '滚动浏览',
  playback: '控制播放',
  meeting: '加入会议',
  tracking: '查看物流',
  other: '其他操作'
};
const ops = {
  search: 'search',
  suggestion: 'search',
  nearby_search: 'search',
  filter: 'filter',
  open_video: 'open_media',
  open_place: 'browse',
  view_routes: 'plan_route',
  route_option: 'mode',
  tab: 'tab',
  digit: 'input',
  decimal: 'input',
  operator: 'calculate',
  evaluate: 'calculate',
  open_share_panel: 'share',
  open_conversation: 'communicate',
  call_store: 'communicate',
  submit_order: 'checkout',
  select_address: 'checkout',
  edit_address: 'checkout',
  fullscreen: 'playback',
  enter_fullscreen: 'playback',
  skip_intro: 'playback',
  play: 'playback',
  pause: 'playback',
  start_playback: 'playback',
  show_player_controls: 'playback',
  cast: 'playback',
  change_speed: 'playback',
  send_message: 'communicate',
  compose: 'input',
  choose_emoji: 'input',
  quote_message: 'communicate',
  forward: 'share',
  attach_image: 'input',
  join_conference: 'meeting',
  open_meeting_details: 'browse',
  view_tracking: 'tracking',
  open_shipments: 'tracking',
  search_shipments: 'search',
  edit_remark: 'input',
  select_coupon: 'checkout',
  edit_delivery_time: 'checkout',
  invoice_settings: 'checkout',
  save_invoice: 'checkout'
};

export function category(a) {
  if (!a) return null;
  if (a.type === 'back') return 'exit';
  if (a.type === 'switch_app') return 'switch_app';
  if (['edit', 'input', 'type'].includes(a.type)) return 'input';
  if (a.type === 'swipe') return 'scroll';
  if (Object.hasOwn(ops, a.operation)) return ops[a.operation];
  return Object.hasOwn(behaviorLabels, a.behavior) ? a.behavior : 'other';
}

// Providers can expose the same operation under a different key.
export function requestedVerb(choice) {
  if (verbs.has(choice.operation) && choice.operation !== 'other') return choice.operation;
  if (category(choice) === 'share') return 'share';
  if (category(choice) === 'plan_route') return 'navigate';
  if (choice.operation === 'call_store') return 'call';
  return null;
}

export const foreground = frame => frame.context.foreground_app_id;
export const activeAction = frame => (frame.action?.app_id === foreground(frame) ? frame.action : null);

// Legacy task vocabulary is a projection of possible transitions, never an observed goal.
export function branches(options, trajectory, foreground) {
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
      if (c.operation === 'select_address' && (e.has_order || /订单|结算/.test(page)))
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

// A complete numeric keyboard is evidence for the input category only.
export function numericKeyboard(controls) {
  return (
    controls.every(c => ['digit', 'decimal', 'operator', 'evaluate'].includes(c.operation)) &&
    new Set(controls.filter(c => c.operation === 'digit' && /^\d$/.test(c.label)).map(c => c.label)).size === 10
  );
}
