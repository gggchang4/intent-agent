// Task code, public label and (when different) the original model wording.
// Preserve the order and text of the standard prompt.
const taskNames = [
  ['place_lookup', '查找门店'],
  ['route_planning', '路线规划'],
  ['group_chat', '群聊沟通', '群聊'],
  ['chat', '聊天'],
  ['address_selection', '选择地址'],
  ['product_purchase', '购买商品', '购物'],
  ['payment', '支付'],
  ['parcel_lookup', '查询快递', '查件'],
  ['video_watch', '观看视频', '看视频'],
  ['join_meeting', '查看入会信息', '查阅会议准备加入'],
  ['video_call', '线上通话', '在线会议']
];
const taskLabels = Object.fromEntries(taskNames);
export const taskOptions = taskNames.map(([id, label, hint = label]) => id + ' ' + hint).join('，') + '，other';
const stageLabels = {
  details: '查看详情',
  results: '选择结果',
  checkout: '确认订单',
  playing: '播放中',
  composing: '编辑消息',
  meeting_details: '查看会议详情',
  loading: '等待加载',
  other: '其他'
};
// Intent code, label and observable success event.
const intentNames = [
  ['share_location', '分享位置', 'location_sent'],
  ['check_route', '查询路线', 'route_options_shown'],
  ['call_store', '联系门店', 'call_connected'],
  ['select_address', '选择地址', 'address_selected'],
  ['purchase', '完成购买', 'order_submitted'],
  ['watch_video', '观看视频', 'playback_started'],
  ['track_parcel', '追踪包裹', 'tracking_shown'],
  ['send_message', '发送消息', 'message_sent'],
  ['attend_meeting', '参加会议', 'meeting_joined']
];
const intentLabels = Object.fromEntries(intentNames);
export const success = Object.fromEntries(intentNames.map(([id, , event]) => [id, event]));
export const labels = {
  ...taskLabels,
  ...stageLabels,
  ...intentLabels,
  new: '新建',
  resume: '恢复',
  tap: '点击',
  edit: '编辑',
  back: '返回',
  switch_app: '切换应用'
};

export const tasks = new Set([...Object.keys(taskLabels), 'other']);
export const stages = new Set(Object.keys(stageLabels));
export const intents = new Set([...Object.keys(intentLabels), 'other']);

// Extended task code, label and the action/object pair projected to Agent 2.
const extraTasks = [
  ['content_browse', '浏览或阅读内容', 'browse', 'content'],
  ['content_search', '搜索内容', 'search', 'content'],
  ['message_review', '查阅消息或邮件', 'read', 'messages'],
  ['audio_playback', '收听音频', 'listen', 'audio'],
  ['code_scanning', '扫码', 'scan', 'code'],
  ['settings_change', '设置调整', 'adjust', 'settings'],
  ['information_lookup', '查询状态信息', 'check', 'status'],
  ['content_interaction', '与内容互动', 'interact', 'content'],
  ['product_browse', '浏览或检索商品', 'browse', 'product'],
  ['gameplay', '游戏', 'play', 'game'],
  ['record_edit', '创建或编辑记录', 'edit', 'record']
];
export const addedTasks = Object.fromEntries(extraTasks);
export const addedIntents = {
  read_content: '阅读图文或浏览信息流',
  find_content: '查找内容',
  check_messages: '查看消息或邮件',
  listen_audio: '听音乐或音频',
  scan_code: '扫描二维码',
  adjust_settings: '调整设置',
  check_status: '查询天气健康等状态',
  engage_content: '点赞收藏评论等互动',
  browse_products: '了解商品',
  play_game: '玩游戏',
  create_record: '记录或编辑信息'
};
export const addedStages = { browsing: '浏览列表', searching: '检索中', editing: '非消息编辑' };

const standard = { tasks, stages, intents, labels };
const extend = (base, added) => new Set([...base, ...Object.keys(added)]);
export const expanded = {
  tasks: extend(tasks, addedTasks),
  stages: extend(stages, addedStages),
  intents: extend(intents, addedIntents),
  labels: { ...labels, ...addedTasks, ...addedIntents, ...addedStages },
  components: Object.fromEntries(extraTasks.map(([id, , action, object_type]) => [id, { action, object_type }]))
};

export const vocabularyFor = features => (features?.vocabulary ? expanded : standard);
