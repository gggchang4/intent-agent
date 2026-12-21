// Keep lookup order stable for archived report JSON.
const taskLabels = {
  place_lookup:'查找门店', route_planning:'路线规划', group_chat:'群聊沟通', chat:'聊天',
  product_purchase:'购买商品', payment:'支付', video_watch:'观看视频', parcel_lookup:'查询快递',
  address_selection:'选择地址', join_meeting:'查看入会信息', video_call:'线上通话'
};
const stageLabels = {
  details:'查看详情', results:'选择结果', checkout:'确认订单', playing:'播放中',
  composing:'编辑消息', meeting_details:'查看会议详情', loading:'等待加载', other:'其他'
};
const intentLabels = {
  share_location:'分享位置', check_route:'查询路线', call_store:'联系门店',
  select_address:'选择地址', purchase:'完成购买', watch_video:'观看视频',
  track_parcel:'追踪包裹', send_message:'发送消息', attend_meeting:'参加会议'
};
export const labels = {
  ...taskLabels, ...stageLabels, ...intentLabels,
  new:'新建', resume:'恢复', tap:'点击', edit:'编辑', back:'返回', switch_app:'切换应用'
};

export const tasks = new Set([...Object.keys(taskLabels), 'other']);
export const stages = new Set(Object.keys(stageLabels));
export const intents = new Set([...Object.keys(intentLabels), 'other']);
export const success = {share_location:'location_sent',check_route:'route_options_shown',call_store:'call_connected',
  select_address:'address_selected',purchase:'order_submitted',watch_video:'playback_started',
  track_parcel:'tracking_shown',send_message:'message_sent',attend_meeting:'meeting_joined'};

// The expanded vocabulary is enabled independently of application ranking.
export const addedTasks={
  content_browse:'浏览或阅读内容',content_search:'搜索内容',message_review:'查阅消息或邮件',
  audio_playback:'收听音频',code_scanning:'扫码',settings_change:'设置调整',
  information_lookup:'查询状态信息',content_interaction:'与内容互动',
  product_browse:'浏览或检索商品',gameplay:'游戏',record_edit:'创建或编辑记录'
};
export const addedIntents={
  read_content:'阅读图文或浏览信息流',find_content:'查找内容',check_messages:'查看消息或邮件',
  listen_audio:'听音乐或音频',scan_code:'扫描二维码',adjust_settings:'调整设置',
  check_status:'查询天气健康等状态',engage_content:'点赞收藏评论等互动',
  browse_products:'了解商品',play_game:'玩游戏',create_record:'记录或编辑信息'
};
export const addedStages={browsing:'浏览列表',searching:'检索中',editing:'非消息编辑'};
