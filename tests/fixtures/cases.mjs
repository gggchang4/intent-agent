import input from './map.json' with {type:'json'};

// 当前截点以前的合成观测。gold 仅供测试断言，禁止作为模型输入。
function frame(seq, app_id, app, page, type, label, region, extra = {}) {
  const window = app_id === 'app_map' ? 'w2' : 'w1';
  const time = '2026-12-16T18:05:0' + (seq - 36) + '.000+08:00';
  return { schema_version: 1, session: 's7', seq, revision: 0, kind: 'user_action',
    event_at: time, available_at: time,
    action: { app_id, window, view: 'v' + (seq - 1), type, target_id: 'old' + seq,
      label, region, match: 'event_source', ...extra },
    current_view: { app_id, app, app_build: 'demo-1', window, id: 'v' + seq, page, entities: {}, targets: {} },
    context: { foreground_app_id: app_id, location_type: '办公区', ongoing: [] },
    system_actions: ['back', 'switch_app'] };
}

const copied = frame(40, 'app_chat', '微信', '项目讨论群', 'copy', '复制店名', 'A 餐厅',
  { name_ref: 'name_1', conversation_ref: 'c7' });
const fromCalendar = frame(40, 'app_calendar', '日历', '日程详情', 'tap', '查看地点', '19:00 赴约，A 餐厅东门店，18:15 出发');
const searched = frame(41, 'app_map', '高德地图', '搜索结果', 'submit', '搜索', 'A 餐厅', { name_ref: 'name_1' });
const trajectories = (source, end = input) => structuredClone([source, searched, end]);
const tap = target_id => ({ type: 'tap', target_id });
function goal(task_type, stage, intent, action, next_task_type, transition, observed_delay_ms) {
  return { task_type, stage, intent, action, next_task_type, transition, observed_delay_ms };
}
const shares = goal('place_lookup', 'details', 'share_location', tap('s1'), 'group_chat', 'resume', 3300);
const routes = goal('place_lookup', 'details', 'check_route', tap('r1'), 'route_planning', 'new', 1400);
const contact = goal('place_lookup', 'details', 'call_store', tap('p1'), null, null, 4300);
const personal = (id, level, outcome, matches) => ({
  id, source: 'personal_' + level, scope: 'group_place_details',
  context: '从微信群复制店名，在地图打开该店详情', outcome, matches, opportunities: 20
});
const shareProfile = [
  personal('m1', 'L2', '下一项任务是恢复原群聊', 17),
  personal('m2', 'L3', '下一步在门店详情点分享', 16),
  { id: 'm3', source: 'ui_transition', app_id: 'app_map', app_build: 'demo-1',
    page: '门店详情', operation: 'open_share_panel', foreground_app_id: 'app_map' }
];
const routeProfile = [
  personal('m4', 'L2', '下一项任务是在地图中新建路线规划，比较不同出行方式', 16),
  personal('m5', 'L3', '下一步点击路线，查看到店耗时', 18)
];
const direct = frame(40, 'app_chat', '微信', '项目讨论群', 'copy', '复制店名',
  '请帮忙打电话问问 A 餐厅东门店今天还有没有包间', { name_ref: 'name_1', conversation_ref: 'c7' });
const unavailable = structuredClone(input);
unavailable.current_view = null;
unavailable.revision = 0;
unavailable.available_at = unavailable.event_at;
const checkout = frame(40, 'app_shop', '商城', '订单确认', 'tap', '收货地址', '选一个新地址');
const address = frame(41, 'app_shop', '商城', '地址列表', 'submit', '筛选地址', '滨江路 18 号，尾号 0816');
address.current_view.entities = {e1:{type:'地址',name:'滨江路 18 号，尾号 0918'},e2:{type:'地址',name:'滨江路 18 号，尾号 0816'}};
address.current_view.targets = Object.fromEntries(['e1','e2'].map((ref,i)=>['d'+i,
  {label:'选择',actions:['tap'],operation:'select_address',entity_ref:ref}]));
const revised = structuredClone(input);
revised.revision = 2;
revised.available_at = '2026-12-16T18:05:08.820+08:00';
revised.current_view.id = 'v9';
revised.current_view.targets.alt = { ...revised.current_view.targets.r1 };
delete revised.current_view.targets.r1;
export const primaryCases = [
  { id:'group-share', title:'从群聊查店 · 常分享位置', frames:trajectories(copied), memory:shareProfile, gold:shares },
  { id:'group-route', title:'从群聊查店 · 常比较路线', frames:trajectories(copied), memory:routeProfile, gold:routes },
  { id:'agenda-route', title:'从日程查店 · 赴约', frames:trajectories(fromCalendar), memory:shareProfile, gold:routes },
  { id:'group-call', title:'临时请求与个人习惯冲突', frames:trajectories(direct), memory:shareProfile, gold:contact },
  { id:'group-cold', title:'冷启动 · 没有个人历史', frames:trajectories(copied), memory:[], gold:shares },
  { id:'no-tree', title:'跳页期间 · 新控件树未到', frames:trajectories(fromCalendar,unavailable),
    memory:[], gold:goal('place_lookup','details','check_route',null,null,null,null) },
  { id:'address', title:'相同按钮 · 选择指定地址', frames:[checkout,address], memory:[],
    gold:goal('address_selection','results','select_address',tap('d1'),'product_purchase','resume',1900) },
  { id:'revised', title:'页面刷新 · 控件 ID 已变', frames:[...trajectories(fromCalendar),revised],
    memory:[], gold:goal('place_lookup','details','check_route',tap('alt'),'route_planning','new',1200) }
];

const scenario=id=>structuredClone(primaryCases.find(c=>c.id===id));
const examples=[
  ['group-route','请帮我查一下去 A 餐厅东门店的路线'],
  ['group-share','麻烦把 A 餐厅东门店的位置发回群里'],
  ['group-call','请帮忙打电话问问 A 餐厅东门店今天还有没有包间']
];

export function pairedCases(){
  return examples.map(([id,request])=>{
    const row=scenario(id);
    row.frames[0].action.region=request;
    row.memory=[];
    return row;
  });
}
