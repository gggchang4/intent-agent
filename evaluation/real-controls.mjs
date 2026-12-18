// Only constants in this dictionary may cross the offline evaluation boundary.
// No original strings, technical IDs, clock, app, path or device identifiers.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const actions=[
  ['搜索','search','查找 搜一搜 search'],['输入','edit','输入框 input edittext textinput'],
  ['发送','send_message','发送消息 send'],['消息','open_conversation','聊天 会话 私信 消息列表 chat message messages'],
  ['联系人','contacts','通讯录 好友 contacts'],['语音','voice','按住说话 语音输入 voice'],
  ['相机','camera','拍摄 拍照 camera'],['图片','gallery','照片 相册 gallery album'],
  ['通话','call','电话 语音通话 呼叫 拨号 call phone'],['视频通话','video_call','视频聊天'],
  ['表情','emoji','emoji'],['分享','open_share_panel','转发 发送给朋友 share forward'],
  ['收藏','favorite','加入收藏 favorite bookmark'],['复制','copy','复制链接 copy'],
  ['位置','location','地图 定位 location map'],['路线','view_routes','路线规划 查路线 交通路线 route'],
  ['导航','start_navigation','开始导航 到这里 去这里 导航去这里 navigate navigation'],
  ['打车','taxi','叫车'],['公共交通','route_option','公交 公交地铁 地铁 步行 驾车 骑行'],
  ['播放','play','继续播放 立即播放 play'],['暂停','pause','暂停播放 pause'],
  ['视频','open_video','视频号 短视频 看视频 video videos'],['直播','live','live'],
  ['全屏','fullscreen','退出全屏 fullscreen'],['倍速','speed','播放速度'],
  ['下一集','next_episode','选集 下一首'],['评论','comment','说点什么 写评论 comment comments'],
  ['点赞','like','赞 like'],['关注','follow','已关注 follow'],['推荐','feed','推荐页 feed'],
  ['购物车','cart','加入购物车 cart'],['购买','buy','立即购买 去购买 马上抢购 buy'],
  ['提交订单','submit_order','确认下单 去结算 结算 下单 checkout'],
  ['订单','orders','全部订单 我的订单 orders'],['地址','select_address','收货地址 选择地址 地址管理'],
  ['支付','pay','付款 去支付 立即支付 确认支付 付款码 收付款 pay payment'],
  ['快递','open_shipments','包裹 查快递 我的快递 待取件'],['物流','view_tracking','查物流 物流详情 查看物流'],
  ['加入会议','join_conference','加入 入会 进入会议 快速会议'],['静音','mute','取消静音 mute'],
  ['扫一扫','scan','扫码 scan'],['下载','download','缓存 download'],['刷新','refresh','refresh'],
  ['筛选','filter','排序 filter'],['发布','publish','发帖 publish'],['编辑','edit','edit'],
  ['新建','create','创建 新增 create'],['添加','add','add'],['更多','more','更多选项 more'],
  ['保存','save','save'],['首页','home_tab','主页 home'],['发现','discover','探索 discover'],
  ['我的','profile','我 个人中心 profile'],['设置','settings','设置中心 settings'],
  ['返回','go_back','后退 返回上一级 back'],['关闭','close','close'],
  ['取消','cancel','cancel'],['确定','confirm','确认 知道了 同意 confirm ok'],
  ['下一步','next','继续 next'],['完成','done','done']
];
const whitelist=new Map(actions.flatMap(([label,,words])=>[label,...words.split(' ')].map(w=>[w,label])));
const known=new Map(actions.map(([label,op])=>[label,op]));
const flag=(n,k,bit,def)=>n.attributes?.[k]==='true'||(n.attributes?.[k]==null && !!(n._omitted & (1<<bit)) && def);
const idTokens=s=>String(s??'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z]+/);
export const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

export function extract(tree,bundle){
  const roots=tree.filter(n=>n.attributes?.focused==='true');
  if(roots.length!==1||roots[0].attributes?.bundleName!==bundle)return null;
  const found=new Set();
  const visit=(node,depth)=>{
    if(!flag(node,'visible',0,true)||!flag(node,'enabled',1,true))return;
    const a=node.attributes;
    const active=flag(node,'clickable',2,false)?0:depth;
    if(active<=2){
      for(const token of [a.text,a.hint,a.description]){
        if(typeof token!=='string')continue;
        const label=whitelist.get(token.trim().toLowerCase());
        if(label) found.add(label);
      }
      if(active===0)for(const token of idTokens(a.id)){
        const label=whitelist.get(token);
        if(label)found.add(label);
      }
    }
    if(['TextInput','TextField','EditText','SearchField'].includes(a.type))found.add('输入');
    for(const child of node.children??[])visit(child,active+1);
  };
  visit(roots[0],Infinity);
  return [...found].sort();
}

// The sensitivity run triggers at the first distinct nonempty control set
// within 30 seconds. Both triggers use only observations up to the decision.
export function firstView(visit,change=false){
  let initial;
  for(const {file,bundle,at} of visit.views){
    if(change && at-visit.t>30000)break;
    let labels;
    try { labels=extract(JSON.parse(readFileSync(file,'utf8')),bundle); }
    catch { throw Error('Failed to decode a local layout'); }
    if(labels===null)continue;
    if(!change)return {labels,at};
    const code=JSON.stringify(labels);
    if(initial===undefined)initial=code;
    else if(labels.length && initial!==code)return {labels,at};
  }
  return null;
}

export function genericView(labels,app){
  if(!Array.isArray(labels)||!labels.every(label=>known.has(label)))throw Error('Non-public control');
  return {app_id:app,app:'应用',app_build:'capture-v1',window:'w',id:'v',
    page:labels.join(' · '),entities:{},targets:Object.fromEntries(labels.map((label,i)=>['k'+i,
      {label,operation:known.get(label),actions:['tap']}]))};
}

// The only request builder. All metadata is synthetic and identical across calls.
export function genericPrefix(labels){
  return ['source','current'].map((app,i)=>{
    const t=new Date(Date.UTC(2026,0,1,0,0,i)).toISOString();
    return {schema_version:1,session:'generic',seq:i+1,revision:0,kind:'state_change',
      event_at:t,available_at:t,action:null,system_actions:['back','switch_app'],
      context:{foreground_app_id:app},current_view:i?genericView(labels,'current'):null};
  });
}
