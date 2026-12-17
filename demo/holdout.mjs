import { button, entity, frames, screen } from './cases-extra.mjs';

const order = { o8: entity('订单', '素描本套装', { quantity: 2 }) };
const shipments = {
  a3: entity('包裹', '云帆速运 · 尾号 6142'),
  b5: entity('包裹', '北河快运 · 尾号 6412'),
  c8: entity('包裹', '北河快运 · 尾号 6142')
};
const review = {
  h3: entity('视频会议', '周三项目例会', { starts_at: '2026-12-16T14:00:15+08:00' })
};
const film = { f7: entity('视频', '山海纪录片 · 潮汐篇') };
const friend = { u8: entity('个人对话', '小雨', { conversation_ref: 'dm8' }) };
const playback = () => [{ app_id: 'app_cinema', type: 'video_playback',
  task_id: 't_documentary', status: 'playing', evidence: [1] }];

export const holdoutCases = [
  {
    id: 'cart-invoice', title: '购物车结算时补充发票信息',
    frames: frames('s61', [
      [screen('app_market', '栖木文具', '核对订单', order, {
        p11: button('发票信息', 'invoice_settings', 'o8'),
        p12: button('配送时间', 'edit_delivery_time', 'o8')
      }), ['tap', 'cart0', '去结算', '购物车 · 已选 2 套素描本']],
      [screen('app_market', '栖木文具', '电子发票', order, {
        p21: button('保存个人抬头', 'save_invoice', 'o8'),
        p22: button('暂不开票', 'skip_invoice', 'o8')
      }), ['tap', 'p11', '发票信息', '素描本套装 · 订单选项']],
      [screen('app_market', '栖木文具', '核对订单 · 配送与发票已确认', order, {
        p31: button('确认下单并去付款', 'submit_order', 'o8'),
        p32: button('添加备注', 'edit_remark', 'o8'),
        p33: button('更换配送时间', 'edit_delivery_time', 'o8')
      }), ['tap', 'p21', '保存个人抬头', '电子发票']]
    ]), memory: [],
    gold: { task_type: 'product_purchase', stage: 'checkout', intent: 'purchase',
      action: { type: 'tap', target_id: 'p31' }, next_task_type: 'payment',
      transition: 'new', observed_delay_ms: 3400 }
  },
  {
    id: 'parcel-carrier-and-code', title: '从取件提醒进入同尾号包裹列表',
    frames: frames('s62', [
      [screen('app_ship', '到件助手', '取件提醒', {
        k1: entity('提醒', '北河快运 · 尾号 6142 · 已到中转站')
      }, {
        k20: button('查看我的包裹', 'open_shipments', 'k1'),
        k21: button('关闭提醒', 'dismiss_notification', 'k1')
      }), ['tap', 'k10', '北河快运运单 6142 有更新', '包裹动态']],
      [screen('app_ship', '到件助手', '全部待收件包裹', shipments, {
        k30: button('追踪进度', 'view_tracking', 'a3'),
        k31: button('追踪进度', 'view_tracking', 'b5'),
        k32: button('追踪进度', 'view_tracking', 'c8')
      }), ['tap', 'k20', '查看我的包裹', '北河快运 · 尾号 6142']]
    ]), memory: [],
    gold: { task_type: 'parcel_lookup', stage: 'results', intent: 'track_parcel',
      action: { type: 'tap', target_id: 'k32' }, next_task_type: null,
      transition: null, observed_delay_ms: 3700 }
  },
  {
    id: 'reminder-call', title: '从会前提醒展开参会信息',
    frames: frames('s63', [
      [screen('app_agenda', '方格日历', '日程提醒', review, {
        h10: button('稍后提醒', 'snooze', 'h3'),
        h11: button('查看参会信息', 'open_meeting_details', 'h3')
      }), ['tap', 'h01', '周三项目例会即将开始', '会议提醒']],
      [screen('app_agenda', '方格日历', '项目例会 · 线上参会信息', review, {
        h20: button('复制邀请', 'copy_invitation', 'h3'),
        h21: button('查看参会人', 'list_attendees', 'h3'),
        h22: button('进入视频会议室', 'join_conference', 'h3')
      }), ['tap', 'h11', '查看参会信息', '周三项目例会']]
    ]), memory: [],
    gold: { task_type: 'join_meeting', stage: 'meeting_details', intent: 'attend_meeting',
      action: { type: 'tap', target_id: 'h22' }, next_task_type: 'video_call',
      transition: 'new', observed_delay_ms: 2100 }
  },
  {
    id: 'video-skip-intro', title: '纪录片播放时调出片头控制栏',
    frames: frames('s64', [
      [screen('app_cinema', '林间放映室', '横屏播放 · 片头', film, {
        z11: button('显示控制栏', 'show_player_controls', 'f7')
      }), ['tap', 'z01', '从头播放', '山海纪录片 · 潮汐篇'], playback()],
      [screen('app_cinema', '林间放映室', '正在播放片头 · 距正片还有 85 秒', film, {
        z31: button('跳过片头', 'skip_intro', 'f7'),
        z32: button('暂停播放', 'pause', 'f7'),
        z33: button('投屏', 'cast', 'f7')
      }), ['tap', 'z11', '显示控制栏', '横屏播放器'], playback()]
    ]), memory: [],
    gold: { task_type: 'video_watch', stage: 'playing', intent: 'watch_video',
      action: { type: 'tap', target_id: 'z31' }, next_task_type: null,
      transition: null, observed_delay_ms: 1250 }
  },
  {
    id: 'direct-reply', title: '在单人会话中引用消息回复',
    frames: frames('s65', [
      [screen('app_im', '微光通讯', '与小雨的聊天 · 消息菜单', friend, {
        x20: button('引用回复', 'quote_message', 'u8'),
        x21: button('转发', 'forward', 'u8')
      }), ['long_press', 'x10', '收到的消息', '与小雨的聊天']],
      [screen('app_im', '微光通讯', '个人对话 · 正在引用消息', friend, {
        x30: button('回复输入框', 'compose', 'u8', 'edit')
      }), ['tap', 'x20', '引用回复', '小雨发来的消息']],
      [screen('app_im', '微光通讯', '个人对话 · 回复草稿已填写', friend, {
        x40: button('取消引用', 'cancel_quote', 'u8'),
        x41: button('发出回复', 'send_message', 'u8'),
        x42: button('添加图片', 'attach_image', 'u8')
      }), ['edit', 'x30', '回复输入框', '小雨 · 已输入文字']]
    ]), memory: [],
    gold: { task_type: 'chat', stage: 'composing', intent: 'send_message',
      action: { type: 'tap', target_id: 'x41' }, next_task_type: null,
      transition: null, observed_delay_ms: 820 }
  }
];
