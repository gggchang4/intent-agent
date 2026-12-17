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
