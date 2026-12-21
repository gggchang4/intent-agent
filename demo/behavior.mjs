import { eligibleHistory } from './habits.mjs';
import { fixedApplicable } from './memory-policy.mjs';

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
  if (a.operation === 'filter') {
    if (['番剧', '综合', '直播', '用户', '影视', '图文'].includes(a.label)) return 'tab';
    if (a.label === '搜索') return 'search';
  }
  return Object.hasOwn(ops, a.operation) ? ops[a.operation] : 'other';
}

export function familyHistory(ctx, history) {
  if (!history.length) return null;
  const rows = eligibleHistory(ctx, history)?.records ?? [];
  const sessions = new Map();
  for (const { behavior: b, session, at } of rows) {
    if (!b || !Array.isArray(b.offered) || !b.offered.includes(b.selected)) continue;
    const previous = sessions.get(session);
    if (!previous || previous.at < at) sessions.set(session, { ...b, at });
    else if (previous.at === at && previous.selected !== b.selected) previous.selected = null;
  }
  const recent = [...sessions.values()].sort((a, b) => b.at - a.at);
  const offers = new Set(ctx.options.filter(o => o.type === 'tap').map(category));
  const leaders = [];
  for (const type of offers) {
    if (type === 'other') continue;
    const votes = recent.filter(v => v.offered.includes(type));
    let weight = 0,
      positive = 0,
      support = 0;
    for (const [i, v] of votes.entries()) {
      const w = 0.8 ** i;
      weight += w;
      if (v.selected === type) {
        support++;
        positive += w;
      }
    }
    if (fixedApplicable({ support, total: votes.length, recent: positive / weight }))
      leaders.push({ type, support, total: votes.length, recent_share: Number((positive / weight).toFixed(4)) });
  }
  return leaders.length === 1 ? leaders[0] : null;
}

// Shared by the local forecast and the full predictor when no specific action is available.
export function pageBehavior(ctx) {
  if (!ctx.v || ctx.last.context.explicit_action) return null;
  const controls = ctx.options.filter(o => o.type === 'tap');
  let type = null;
  if (
    controls.length >= 3 &&
    controls.every(c => c.operation === 'tab') &&
    ctx.last.action?.type === 'tap' &&
    ctx.prefix.at(-2)?.current_view?.id === ctx.last.action.view &&
    ctx.prefix.at(-2)?.current_view?.targets[ctx.last.action.target_id]?.operation === 'tab'
  )
    type = 'tab';
  if (
    new Set(controls.filter(c => c.operation === 'digit' && /^\d$/.test(c.label)).map(c => c.label)).size === 10 &&
    controls.every(c => ['digit', 'decimal', 'operator', 'evaluate'].includes(c.operation)) &&
    (!ctx.last.action || ctx.last.action?.type === 'tap')
  )
    type = 'input';
  return type
    ? { type, label: behaviorLabels[type], specificity: 'behavior_only', basis: 'page_affordance', action_ids: [] }
    : null;
}
