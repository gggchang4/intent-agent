// 每条轨迹在预测点结束，下一操作和间隔仅供离线评测。
const entity = (type, name, extra = {}) => ({ type, name, ...extra });
const button = (label, operation, entity_ref = 'e1', action = 'tap') =>
  ({ label, operation, entity_ref, actions: [action] });
const screen = (app_id, app, page, entities, targets, window = 'w1') =>
  ({ app_id, app, app_build: 'demo-1', window, page, entities, targets });

function frames(session, steps) {
  return steps.map(([view, event, ongoing = []], index) => {
    const seq = index + 1;
    const previous = steps[index - 1]?.[0] ?? view;
    const [type, target_id, label, region] = event ?? [];
    const time = '2026-12-16T14:00:' + String(seq * 3).padStart(2, '0');
    return {
      schema_version: 1, session, seq, revision: 0, kind: event ? 'user_action' : 'state_change',
      event_at: time + '.000+08:00', available_at: time + '.120+08:00',
      action: event ? {
        app_id: previous.app_id, window: previous.window, view: 'v' + index,
        type, target_id, label, region, match: target_id ? 'event_source' : 'system'
      } : null,
      current_view: { ...view, id: 'v' + seq },
      system_actions: ['back', 'switch_app'],
      context: { foreground_app_id: view.app_id, location_type: null, ongoing }
    };
  });
}

export { entity, button, screen, frames };

const item = { e1: entity('商品', '便携折叠伞', { quantity: 1 }) };
const episode = { e1: entity('视频', '城市漫游 · 第三集') };
const parcels = {
  e1: entity('包裹', '青禾快递 · 尾号 2786'),
  e2: entity('包裹', '青禾快递 · 尾号 2876'),
  e3: entity('包裹', '青禾快递 · 尾号 2867')
};
const conversation = { e1: entity('会话', '项目小组', { conversation_ref: 'c4' }) };
const audio = () => [{ app_id: 'app_music', task_id: 't_music', type: 'audio_playback',
  status: 'playing', evidence: [1] }];
const meeting = { e1: entity('线上会议', '设计评审', { starts_at: '2026-12-16T14:00:30+08:00' }) };

export const extraCases = [
  {
    id: 'checkout-submit', title: '确认商品规格后提交订单',
    frames: frames('s21', [
      [screen('app_shop', '青禾商城', '商品规格', item, {
        c1: button('确定', 'confirm_variant'), c2: button('取消', 'cancel_variant')
      }), ['tap', 'p0', '立即购买', '便携折叠伞']],
      [screen('app_shop', '青禾商城', '确认订单', item, {
        c3: button('修改地址', 'edit_address'), c4: button('提交订单', 'submit_order'),
        c5: button('选择优惠券', 'select_coupon')
      }), ['tap', 'c1', '确定', '便携折叠伞 · 深蓝色 · 1 件']]
    ]), memory: [],
    gold: { task_type: 'product_purchase', stage: 'checkout', intent: 'purchase',
      action: { type: 'tap', target_id: 'c4' }, next_task_type: 'payment',
      transition: 'new', observed_delay_ms: 4200 }
  },
  {
    id: 'video-fullscreen', title: '播放中展开控制栏',
    frames: frames('s22', [
      [screen('app_video', '青禾视频', '视频详情', episode, {
        v1: button('播放', 'start_playback'), v2: button('收藏', 'favorite')
      }), ['tap', 'v0', '第三集', '城市漫游']],
      [screen('app_video', '青禾视频', '视频播放中 · 竖屏小窗', episode, {
        v3: button('暂停', 'pause'), v4: button('倍速', 'change_speed'),
        v5: button('全屏', 'enter_fullscreen')
      }), ['tap', 'v1', '播放', '城市漫游 · 第三集'],
      [{ app_id: 'app_video', task_id: 't_video', type: 'video_playback', status: 'playing', evidence: [2] }]]
    ]), memory: [],
    gold: { task_type: 'video_watch', stage: 'playing', intent: 'watch_video',
      action: { type: 'tap', target_id: 'v5' }, next_task_type: null,
      transition: null, observed_delay_ms: 1450 }
  },
  {
    id: 'parcel-duplicate-labels', title: '三个同名物流入口按单号区分',
    frames: frames('s23', [
      [screen('app_parcels', '青禾快递', '查询运单', { e1: entity('运单查询', '尾号 2876') }, {
        q1: button('查询', 'search_shipments')
      }), ['edit', 'q0', '运单号', '输入尾号 2876']],
      [screen('app_parcels', '青禾快递', '包裹查询结果与相近记录', parcels, {
        q2: button('查看物流', 'view_tracking', 'e1'),
        q3: button('查看物流', 'view_tracking', 'e2'),
        q4: button('查看物流', 'view_tracking', 'e3')
      }), ['tap', 'q1', '查询', '运单尾号 2876']]
    ]), memory: [],
    gold: { task_type: 'parcel_lookup', stage: 'results', intent: 'track_parcel',
      action: { type: 'tap', target_id: 'q3' }, next_task_type: null,
      transition: null, observed_delay_ms: 2800 }
  },
  {
    id: 'music-and-chat', title: '音乐后台播放时回复新消息',
    frames: frames('s24', [
      [screen('app_music', '青禾音乐', '正在播放', { e1: entity('歌曲', '海风练习曲') }, {
        m1: button('暂停', 'pause')
      }), ['tap', 'm0', '播放', '海风练习曲'], audio()],
      [screen('app_chat', '青禾聊天', '消息列表', conversation, {
        m2: button('项目小组 · 1 条未读', 'open_conversation')
      }, 'w2'), ['switch_app', null, '切换应用', '青禾聊天'], audio()],
      [screen('app_chat', '青禾聊天', '聊天页', conversation, {
        m3: button('消息输入框', 'compose', 'e1', 'edit')
      }, 'w2'), ['tap', 'm2', '项目小组 · 1 条未读', '消息列表'], audio()],
      [screen('app_chat', '青禾聊天', '聊天页 · 有未发送草稿', conversation, {
        m4: button('表情', 'choose_emoji'), m5: button('发送', 'send_message')
      }, 'w2'), ['edit', 'm3', '消息输入框', '项目小组 · 已输入文字'], audio()]
    ]), memory: [],
    gold: { task_type: 'chat', stage: 'composing', intent: 'send_message',
      action: { type: 'tap', target_id: 'm5' }, next_task_type: null,
      transition: null, observed_delay_ms: 900 }
  },
  {
    id: 'calendar-meeting', title: '会前从日历进入线上会议',
    frames: frames('s25', [
      [screen('app_calendar', '青禾日历', '今日日程', meeting, {
        d1: button('设计评审', 'open_meeting_details')
      }), ['tap', 'd0', '今天', '日历']],
      [screen('app_calendar', '青禾日历', '会议详情 · 即将开始', meeting, {
        d2: button('复制会议链接', 'copy_meeting_link'), d3: button('加入会议', 'join_conference'),
        d4: button('编辑日程', 'edit_event')
      }), ['tap', 'd1', '设计评审', '14:00 开始的线上会议']]
    ]), memory: [],
    gold: { task_type: 'join_meeting', stage: 'meeting_details', intent: 'attend_meeting',
      action: { type: 'tap', target_id: 'd3' }, next_task_type: 'video_call',
      transition: 'new', observed_delay_ms: 2600 }
  },
  {
    id: 'idle-refresh', title: '无用户交互的空白刷新',
    frames: frames('s26', [
      [screen('app_system', '系统界面', null, {}, {}), null],
      [screen('app_system', '系统界面', null, {}, {}), null]
    ]), memory: [],
    gold: { task_type: null, stage: null, intent: null, action: null,
      next_task_type: null, transition: null, observed_delay_ms: null }
  }
];
