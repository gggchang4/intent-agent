// Public labels are projections. Legacy adapters retain their original vocabulary.
const taskNames = [
  ['place_lookup', '查找地点'],
  ['route_planning', '路线规划'],
  ['group_chat', '群聊沟通'],
  ['chat', '聊天'],
  ['address_selection', '选择地址'],
  ['product_purchase', '购买商品'],
  ['payment', '支付'],
  ['parcel_lookup', '查询快递'],
  ['video_watch', '观看视频'],
  ['join_meeting', '查看入会信息'],
  ['video_call', '线上通话']
];
const taskLabels = Object.fromEntries(taskNames);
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
// Legacy labels are a lossy projection. All combinations of action and object are allowed.
const intentNames = [
  ['share_location', '分享位置', 'location_sent', 'share', 'location'],
  ['check_route', '查询路线', 'route_options_shown', 'navigate', 'location'],
  ['call_store', '联系门店', 'call_connected', 'call', 'store'],
  ['select_address', '选择地址', 'address_selected', 'select', 'address'],
  ['purchase', '完成购买', 'order_submitted', 'purchase', 'product'],
  ['watch_video', '观看视频', 'playback_started', 'watch', 'video'],
  ['track_parcel', '追踪包裹', 'tracking_shown', 'track', 'parcel'],
  ['send_message', '发送消息', 'message_sent', 'send', 'message'],
  ['attend_meeting', '参加会议', 'meeting_joined', 'attend', 'meeting']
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
const extraIntents = [
  ['read_content', '阅读图文或浏览信息流', null, 'read', 'content'],
  ['find_content', '查找内容', null, 'search', 'content'],
  ['check_messages', '查看消息或邮件', null, 'read', 'message'],
  ['listen_audio', '听音乐或音频', null, 'listen', 'audio'],
  ['scan_code', '扫描二维码', null, 'scan', 'code'],
  ['adjust_settings', '调整设置', null, 'adjust', 'settings'],
  ['check_status', '查询天气健康等状态', null, 'check', 'status'],
  ['engage_content', '点赞收藏评论等互动', null, 'interact', 'content'],
  ['browse_products', '了解商品', null, 'browse', 'product'],
  ['play_game', '玩游戏', null, 'play', 'game'],
  ['create_record', '记录或编辑信息', null, 'edit', 'record']
];
export const addedIntents = Object.fromEntries(extraIntents);

const projections = [...intentNames, ...extraIntents];
export const intentVerb = type => projections.find(row => row[0] === type)?.[3];
export const intentObject = type => projections.find(row => row[0] === type)?.[4];
export const verbs = new Set([
  ...projections.map(row => row[3]),
  'compare',
  'save',
  'create',
  'transfer',
  'open',
  'other'
]);
export const objectTypes = new Set([...projections.map(row => row[4]), 'file', 'person', 'event', 'other']);
export const targets = new Set(['self', 'contact', 'group', 'source', 'external']);

export function projectIntent(action, objectType, allowed) {
  const id = projections.find(row => row[3] === action && row[4] === objectType)?.[0];
  return allowed.intents.has(id) ? id : 'other';
}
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

// V9 uses a single schema. The feature flag still selects the V8 adapter's dictionary.
export const vocabularyFor = (features, proposal) =>
  Array.isArray(proposal?.intents) || features?.vocabulary ? expanded : standard;
