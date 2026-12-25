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
  ['share_location', '分享位置', 'share', 'location'],
  ['check_route', '查询路线', 'navigate', 'location'],
  ['call_store', '联系门店', 'call', 'store'],
  ['select_address', '选择地址', 'select', 'address'],
  ['purchase', '完成购买', 'purchase', 'product'],
  ['watch_video', '观看视频', 'watch', 'video'],
  ['track_parcel', '追踪包裹', 'track', 'parcel'],
  ['send_message', '发送消息', 'send', 'message'],
  ['attend_meeting', '参加会议', 'attend', 'meeting']
];
const intentLabels = Object.fromEntries(intentNames);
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

// Additional task labels used by the recognizer.
const extraTasks = [
  ['content_browse', '浏览或阅读内容'],
  ['content_search', '搜索内容'],
  ['message_review', '查阅消息或邮件'],
  ['audio_playback', '收听音频'],
  ['code_scanning', '扫码'],
  ['settings_change', '设置调整'],
  ['information_lookup', '查询状态信息'],
  ['content_interaction', '与内容互动'],
  ['product_browse', '浏览或检索商品'],
  ['gameplay', '游戏'],
  ['record_edit', '创建或编辑记录']
];
export const addedTasks = Object.fromEntries(extraTasks);
const extraIntents = [
  ['read_content', '阅读图文或浏览信息流', 'read', 'content'],
  ['find_content', '查找内容', 'search', 'content'],
  ['check_messages', '查看消息或邮件', 'read', 'message'],
  ['listen_audio', '听音乐或音频', 'listen', 'audio'],
  ['scan_code', '扫描二维码', 'scan', 'code'],
  ['adjust_settings', '调整设置', 'adjust', 'settings'],
  ['check_status', '查询天气健康等状态', 'check', 'status'],
  ['engage_content', '点赞收藏评论等互动', 'interact', 'content'],
  ['browse_products', '了解商品', 'browse', 'product'],
  ['play_game', '玩游戏', 'play', 'game'],
  ['create_record', '记录或编辑信息', 'edit', 'record']
];
export const addedIntents = Object.fromEntries(extraIntents);

const projections = [...intentNames, ...extraIntents];
export const intentVerb = type => projections.find(row => row[0] === type)?.[2];
export const intentObject = type => projections.find(row => row[0] === type)?.[3];
export const verbs = new Set([
  ...projections.map(row => row[2]),
  'compare',
  'save',
  'create',
  'transfer',
  'open',
  'other'
]);
export const objectTypes = new Set([...projections.map(row => row[3]), 'file', 'person', 'event', 'other']);
export const targets = new Set(['self', 'contact', 'group', 'source', 'external']);

export function projectIntent(action, objectType, allowed) {
  const id = projections.find(row => row[2] === action && row[3] === objectType)?.[0];
  return allowed.intents.has(id) ? id : 'other';
}
export const addedStages = { browsing: '浏览列表', searching: '检索中', editing: '非消息编辑' };

const standard = { tasks, stages, intents, labels };
const extend = (base, added) => new Set([...base, ...Object.keys(added)]);
export const expanded = {
  tasks: extend(tasks, addedTasks),
  stages: extend(stages, addedStages),
  intents: extend(intents, addedIntents),
  labels: { ...labels, ...addedTasks, ...addedIntents, ...addedStages }
};

// V9 uses a single schema. The feature flag still selects the V8 adapter's dictionary.
export const vocabularyFor = (features, proposal) =>
  Array.isArray(proposal?.intents) || features?.vocabulary ? expanded : standard;
