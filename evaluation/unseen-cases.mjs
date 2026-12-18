// Evaluation-only. These are authored GUI prefixes, not natural phone logs.
// Types below define splits and an aggregate recognition audit. The model
// receives frames only. The outcome generator lives in a separate module.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepare} from '../demo/engine.mjs';

export const source='sim_chat', hub='sim_center', alternate='sim_notes';
const services = [
  ['地点','店铺资料','分享/open_share_panel 路线/view_routes 联系商家/call_store',
    '周边去处 · 商户卡片','拨号/call_store 转给朋友/open_share_panel 收藏/favorite 到这里/start_navigation'],
  ['路线目的地','交通方案','最快/filter 换乘少/filter 公交/route_option 开始导航/start_navigation',
    '行程助手 · 多种走法','预览全程/view_routes 出发/start_navigation 骑车/route_option 步行/route_option'],
  ['包裹','待取件列表','物流详情/view_tracking 再次提醒/remind 联系快递员/call_courier',
    '寄递服务 · 在途包裹','查看运送节点/view_tracking 展开运单/open_shipment 复制单号/copy_number'],
  ['商品','订单确认','修改地址/edit_address 提交订单/submit_order 选优惠券/coupon',
    '团购 · 确认购买','选择规格/sku 加一件/increase 确认下单/submit_order'],
  ['会议','会议邀请','加入会议/join_conference 复制链接/copy_link 参会人/members',
    '日程 · 即将开始','入会/join_conference 检测设备/check_devices 发消息/open_conversation'],
  ['视频','短片搜索结果','播放视频/open_video 关注作者/follow 收藏/favorite',
    '放映厅 · 选集','缓存/download 从头播放/play 下一集/open_video'],
  ['收货地址',null,null,'配送 · 选择收货地址','设为收货点/select_address 新增地址/edit_address'],
  ['联系人',null,null,'私信 · 会话','输入消息/compose 发送/send_message 表情/emoji'],
  ['待支付订单',null,null,'收银台 · 支付方式','选择储蓄卡/select_card 立即付款/pay 取消/cancel'],
  ['进行中的会议',null,null,'在线会议 · 通话中','关闭麦克风/mute 共享窗口/share_screen 退出/leave']
];
const places='银杏书屋 江畔茶社 新桥影院 玉兰花店 松风面馆 南街画廊 海棠烘焙 榆木食堂 青苔民宿 南山陶坊 云杉农庄 竹里小馆 星河剧院 白鹭客栈 雨巷咖啡'.split(' ');
// The first three goals share the same visible controls, object and page at
// each index. Only the earlier interaction distinguishes them.
const cases=[
  [0,'place_lookup','share_location',places,
   '给同学分享位置|群友等着收地址|把定位转给大家|同事要我发地图位置|给家人发这个地点|大家要一份定位',
   '他要在地图上看到这家店，给他转个坐标|让群里的人也能点开这个地方|把集合点贴到聊天里|把店铺的地址卡片丢进讨论组',
   '同伴要一张能直接点开的地图卡|伙伴找不到集合点，给他个定位|让其余人都能看到在哪儿碰头|把这个点位转给等我的人','把这里的坐标丢给同行的朋友'],
  [0,'place_lookup','check_route',places,
   '查一下去那里的路线|看看怎么去|从家到那里怎么走|查询公交路线|去这里的交通方案|找一条步行路线',
   '骑车过去得拐几个弯|看看坐哪趟车能到|走过去远不远|从车站出发得换几趟地铁',
   '开车到店要花多久|找条少走路的走法|想知道从这儿过去在哪儿下车|我出发了，带我到店门口','去那边乘什么车'],
  [0,'place_lookup','call_store',places,
   '打电话问下店家|查联系电话|致电前台|找商户电话|拨号联系店员|给负责人打通电话',
   '想跟这家店通个话|问店员，座机号码是多少|让前台接一下电话|接通店里的座机',
   '要直接和老板通话确认|我想听听店员口头答复，拨过去|看看能拨哪个号码|能联系到店家的热线在哪儿','给柜台去个电话'],
  [1,'route_planning','check_route','西岭站 枫林公园 云湖机场 东山码头 南湖图书馆 龙泉镇 竹溪桥 果园站 丽景广场 春光路 白马村 海星岛 芦苇湾 中环商场 荷花池',
   '比较路线|选公交方案|看看怎么走|找车次|看看步行路线|出行时间',
   '换乘能不能更少|计算到达时间|看骑行用时|能否避开拥堵',
   '从出发点到这儿怎么最快|从单位到这里有哪些走法|要赶在关门前到|哪条路少走一段','查到这里的交通'],
  [2,'parcel_lookup','track_parcel','木板快件 陶杯快件 书本快件 绿植快件 茶叶快件 文具快件 积木包裹 球鞋包裹 台灯包裹 拼图包裹 画纸运单 围巾运单 花盆运单 饼干运单 玩具箱',
   '查快递|查看物流|包裹到哪了|看派件进度|查询运单|看快递状态',
   '快送到了吗|等的东西还在路上吗|查签收记录|今天会派送吗',
   '查最近一次中转|有新的揽收记录吗|想知道还有几天能收到|确认到没到驿站','查看现在送到哪'],
  [3,'product_purchase','purchase','茶壶 收纳篮 骑行帽 扫把 泡面碗 台历 擦手巾 烤箱 茶盘 键盘 收音机 鲜花 面包 折叠椅 木盒',
   '买一个|提交订单|准备下单|购买商品|加入购物车后结算|选好准备买',
   '凑够优惠就下单|买两份|确认规格后买|决定入手',
   '结算这件东西|准备确认购买数量|再帮家人订一件|把这件拍下来','订一个'],
  [4,'join_meeting','attend_meeting','设计例会 测试碰头会 信息分享会 读书会 春季研讨会 上线评审 进度沟通会 线上讲座 午间直播课 面谈 答辩说明会 财务说明会 产品评审会 研究讨论会 组会',
   '参加会议|准备入会|加入视频会议|参会提醒|参加线上会议|进入会议室',
   '轮到我参会|开会时间到了|连接线上会场|进会议听一下',
   '大家已经在会议室了|我要接入讨论|上线参与这场活动|从邀请中进入会场','参与这场远程讨论'],
  [5,'video_watch','watch_video','拉花演示 手工课 森林纪录片 折纸视频 编程课 球赛集锦 风光短片 陶艺录像 海洋纪录片 舞蹈教程 钢琴演奏 赛事回放 摄影教学 旅行日记 冰川影像',
   '看视频|播放短片|看教程|想看这一集|观看回放|看完这段',
   '从头再看一次|我想看这个片段|看看录像|找这部片子',
   '接着上次的进度看|从第一集开始放|我想把后半段看完|点开看看讲了什么','观看这部作品'],
  [6,'address_selection','select_address','小区门卫 公司前台 自提柜 宿舍楼下','更换收货点|包裹送到新地点|换个收件地址|这次送到那里'],
  [7,'chat','send_message','组员甲 讲师乙 队友丙 同学丁','回复对方时间|告诉他我到了|回一句收到|发一条私信'],
  [8,'payment','purchase','日用订单 车票订单 课程订单 会员订单','确认付款|完成支付|结清这笔费用|付尾款'],
  [9,'video_call','attend_meeting','晨间签到 访谈现场 培训会场 项目同步','打开麦克风发言|会议中要投屏|参与远程讨论|现在需要开麦']
];

const iso=n=>new Date(n).toISOString();
const patterns = {
  learn:['群聊','copy','复制消息','搜索','submit','检索结果','打开条目','open_item'],
  entry:['讨论组','long_press','选中消息','从收藏进入','tap','收藏夹','查看卡片','read_card'],
  page:['对话','copy','复制内容','打开服务','tap','最近访问','继续办理','resume_service'],
  task:['通知中心','tap','打开提醒','进入服务','tap','服务清单','查看进度','inspect'],
  path:['备忘录','copy','复制文本','搜索','submit','检索结果','打开条目','open_item']
};
export function prefix(spec, user='model-capture', session='sample', at=Date.UTC(2026,0,10)) {
  const {split,subject,topic,service}=spec;
  const [entity,old,ops,novel,revised]=services[service];
  const [where,method,label,open,how,middle,button,operation]=patterns[split];
  const fresh=split==='page'||split==='task';
  const frame=(seq,app,page,action,controls=[])=>{
    const time=at+1000*(seq-1);
    const targets=Object.fromEntries(controls.map(([label,operation],i)=>['k'+i,
      {label,operation,entity_ref:'e',actions:['tap']}]));
    return {schema_version:1,session,seq,revision:0,event_at:iso(time),available_at:iso(time+50),
      kind:'user_action',context:{user_ref:user,foreground_app_id:app},system_actions:['back','switch_app'],
      action:{app_id:app,window:'w',view:'p'+(seq-1),target_id:null,match:'event_source',...action},
      current_view:{app_id:app,app:app===hub?'综合服务':app===source?'消息':'笔记',app_build:'bench-1',
        window:'w',id:'p'+seq,page,entities:{e:{name:subject,type:seq===3?entity:'条目'}},targets}};
  };
  return [
    frame(1,split==='path'?alternate:source,where,{type:method,label,region:subject+' · '+topic}),
    frame(2,hub,middle,{type:how,label:open,region:subject},[[button,operation]]),
    frame(3,hub,fresh?novel:old,{type:'tap',label:button,region:subject,target_id:'k0'},
      (fresh?revised:ops).split(' ').map(s=>s.split('/')))
  ];
}

export function catalog(){
  const items=[];
  for(const [goal,[service,task,intent,names,...sets]] of cases.entries()){
    const subjects=Array.isArray(names)?names:names.split(' ');
    const splits=service>=6?['task']:['learn','entry','page','path'];
    let offset=0;
    for(const [j,split] of splits.entries()) for(const topic of sets[j].split('|')){
      const spec={goal,service,task,intent,split,topic,subject:subjects[offset++]};
      const ctx=prepare(prefix(spec));
      assert.ok(spec.subject && !ctx.request && !ctx.payload.memory.length);
      const key=createHash('sha256').update(JSON.stringify(ctx.payload)).digest('hex');
      items.push({...spec,key});
    }
    assert.equal(offset,subjects.length);
  }
  assert.equal(new Set(items.map(c=>c.key)).size,items.length);
  return items;
}
