// Export only public UI vocabulary. Never use a message, name, path or raw ID as a label.
const words=new Set(('搜索 输入 发送 消息 聊天 会话 私信 联系人 通讯录 群聊 语音 语音通话 通话 视频通话 拨号 电话 相机 拍照 图片 相册 文件 分享 转发 收藏 复制 复制链接 '+
  '位置 地图 路线 路线规划 导航 开始导航 地铁 公交 驾车 步行 打车 到这里 播放 暂停 视频 视频号 直播 全屏 倍速 弹幕 评论 点赞 关注 推荐 '+
  '商品 商品详情 店铺 购物车 加入购物车 购买 立即购买 去结算 提交订单 订单 订单详情 全部订单 地址 收货地址 支付 付款 收付款 快递 物流 包裹 物流详情 '+
  '会议 加入会议 入会 静音 麦克风 扫一扫 下载 刷新 筛选 发布 编辑 新建 添加 更多 保存 首页 发现 我的 设置 返回 关闭 取消 确定 下一步 完成 '+
  '查看详情 详情 查看全部 通知 历史记录 动态 朋友 朋友圈 音乐 歌单 天气 运动 健康 步数 日历 时钟 待办 阅读 书架 目录 邮件 笔记 应用 服务').split(' '));
const hints=new Map(Object.entries({chat:'消息',message:'消息',messages:'消息',send:'发送',search:'搜索',
  video:'视频',play:'播放',share:'分享',map:'地图',route:'路线',order:'订单',cart:'购物车',pay:'支付',
  meeting:'会议',call:'通话',camera:'相机',photo:'图片',album:'相册',music:'音乐',settings:'设置'}));
const unique=values=>[...new Set(values.filter(Boolean))];
const flag=(node,key,bit)=>node.attributes[key]===true||node.attributes[key]==='true'||
  (node.attributes[key]==null&&!!(node._omitted&(1<<bit)));
const yes=x=>x===true||x==='true';
const bounds=s=>{
  const m=typeof s==='string'&&s.match(/^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/);
  const r=m?m.slice(1).map(Number):s;
  return Array.isArray(r)&&r.length===4&&r.every(Number.isFinite)&&r[2]>r[0]&&r[3]>r[1]?r:null;
};
function label(value){
  if(typeof value!=='string')return;
  const text=value.trim();
  if(words.has(text))return text;
  if(/^[¥￥]\s*\d+(?:\.\d{1,2})?$/.test(text))return '金额';
  if(/^\d+(?:\.\d+)?\s*(公里|千米|km|米)$/.test(text))return '距离';
  if(/^\d+\s*(分钟|秒|小时)$/.test(text))return '时长';
}

// A clickable container owns its non-interactive descendants, never another button.
function inspect(tree,bundle){
  const roots=Array.isArray(tree)?tree.filter(n=>yes(n?.attributes?.focused)):[];
  if(!bundle||roots.length!==1||roots[0].attributes.bundleName!==bundle)return null;
  const root=roots[0],screen=bounds(root.attributes.bounds);
  const targets=[],weak=[],zones=new Map(),extra={};
  function walk(node,path,enabled){
    const a=node.attributes??{};
    if(!node.attributes||!flag(node,'visible',0)||Number(a.opacity)===0||
      /password|验证码|密码|one.time.code/i.test([a.type,a.id,a.hint,a.description,a.text].join(' ')))return [];
    const rect=bounds(a.bounds);
    if(screen&&rect&&(rect[0]>=screen[2]||rect[2]<=screen[0]||rect[1]>=screen[3]||rect[3]<=screen[1]))return [];
    const relative=screen&&rect?((rect[1]+rect[3])/2-screen[1])/(screen[3]-screen[1]):.5;
    const zone=relative<.2?'top':relative>.8?'bottom':'middle';
    if(!zones.has(zone))zones.set(zone,{text:[],tap:[],selected:[]});
    const area=zones.get(zone);
    enabled=enabled&&flag(node,'enabled',1);
    const actions=enabled?[yes(a.clickable)&&'tap',yes(a.longClickable)&&'long_press',yes(a.scrollable)&&'scroll'].filter(Boolean):[];
    if(actions.includes('scroll'))extra.scroll=true;
    if(actions.includes('long_press'))extra.longPress=true;
    const input=/^(?:TextInput|TextField|EditText|SearchField)$/.test(a.type);
    const own=input?['输入框']:unique([a.text,a.hint,a.description,a.originalText].map(label));
    const parts=[...own];
    for(const [i,child] of (node.children??[]).entries())parts.push(...walk(child,path+'/'+i,enabled));
    const names=unique(parts).slice(0,3);
    if(yes(a.selected)||yes(a.checked))area.selected.push(...names);
    if(!actions.length){
      if(own.length&&(/heading|title/i.test(a.type)||zone==='top'&&/title/i.test(a.id)))area.title??=own[0];
      area.text.push(...own);
      return names;
    }
    const caption=names.join('·');
    if(actions.includes('tap')){
      if(caption)area.tap.push(caption);
      for(const word of String(a.id??'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z]+/))
        if(hints.has(word))weak.push(hints.get(word));
    }else area.text.push(...own);
    if(rect)targets.push({path,rect,zone,actions,caption});
    return [];
  }
  walk(root,'',true);
  const regions=[],seen=new Set();
  for(const zone of ['top','middle','bottom']){
    const area=zones.get(zone);
    if(!area)continue;
    const region={zone};
    if(area.title){region.title=area.title;seen.add(area.title);}
    for(const key of ['selected','tap','text']){
      const values=unique(area[key]).filter(t=>key!=='text'||!seen.has(t)).slice(0,key==='tap'?5:3);
      if(values.length)region[key]=values;
      for(const value of values)for(const token of value.split('·'))seen.add(token);
    }
    if(Object.keys(region).length>1)regions.push(region);
  }
  const weakId=unique(weak).filter(x=>!seen.has(x)).slice(0,5);
  return {targets,screen,signals:{...(regions.length&&{regions}),...(weakId.length&&{weakId}),...extra}};
}

export function uiSignals(tree,bundle){
  return inspect(tree,bundle)?.signals??null;
}

// Same coordinate space and monotonic millisecond clock. The caller must supply
// the exact pre-event UI revision. A touch window without a point never binds.
export function bindTouch(snapshot,event,asOf){
  if(!snapshot||!event||!['tap','long_press','scroll'].includes(event.type))return null;
  for(const key of ['user','session','bundle','view']){
    if(typeof snapshot[key]!=='string'||!snapshot[key].trim()||event[key]!==snapshot[key])return null;
  }
  for(const key of ['seq','revision']){
    if(!Number.isSafeInteger(snapshot[key])||snapshot[key]<0||event[key]!==snapshot[key])return null;
  }
  const {x,y,at,availableAt,type}=event;
  if(![x,y,at,availableAt,snapshot.availableAt,asOf].every(Number.isFinite)||
    !(snapshot.availableAt<=at&&at<=availableAt&&availableAt<=asOf))return null;
  const ui=inspect(snapshot.tree,snapshot.bundle);
  const inside=r=>r&&x>=r[0]&&x<r[2]&&y>=r[1]&&y<r[3];
  if(!inside(ui?.screen))return null;
  const hits=ui.targets.filter(t=>inside(t.rect)&&t.actions.includes(type));
  const leaves=hits.filter(t=>!hits.some(other=>other.path.startsWith(t.path+'/')));
  if(leaves.length!==1||!leaves[0].caption)return null;
  return {type,zone:leaves[0].zone,target:leaves[0].caption,source:'hit_test'};
}

// Check the compact observation without editing it or rebuilding the payload.
// The caller binds the envelope and verifies the source against its own prefix.
export function validateSignals(signals,frame){
  const field=(o,k)=>{
    const descriptor=Object.getOwnPropertyDescriptor(o,k);
    return descriptor?.enumerable&&Object.hasOwn(descriptor,'value');
  };
  const shape=(o,rules)=>o!==null&&typeof o==='object'&&
    [Object.prototype,null].includes(Object.getPrototypeOf(o))&&
    Reflect.ownKeys(o).every(k=>Object.hasOwn(rules,k)&&field(o,k)&&rules[k](o[k]));
  const list=(a,max,check)=>{
    if(!Array.isArray(a)||Object.getPrototypeOf(a)!==Array.prototype||!a.length||
       a.length>max||Reflect.ownKeys(a).length!==a.length+1)return false;
    for(let i=0;i<a.length;i++)if(!field(a,i)||!check(a[i]))return false;
    return new Set(a).size===a.length;
  };
  const token=s=>words.has(s)||['输入框','金额','距离','时长'].includes(s);
  const caption=s=>typeof s==='string'&&s.length<=32&&list(s.split('·'),3,token);
  const weak=new Set(hints.values());
  const brief=o=>shape(o,{visible:a=>list(a,7,caption),weakId:a=>list(a,3,x=>weak.has(x))});
  const source=o=>shape(o,{app:id=>typeof id==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,254}$/.test(id),
    last:brief,earlier:brief})&&Object.hasOwn(o,'app')&&(!Object.hasOwn(o,'earlier')||Object.hasOwn(o,'last'));
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const touches=o=>shape(o,{click:count,longClick:count,swipe:count,unknown:count});
  const bool=v=>typeof v==='boolean';
  const region=o=>shape(o,{zone:z=>['top','middle','bottom'].includes(z),title:token,
    tap:a=>list(a,5,caption),text:a=>list(a,3,token),selected:a=>list(a,3,token)})&&
    Object.hasOwn(o,'zone')&&Object.keys(o).length>1;
  const current=o=>!!frame?.current_view&&typeof frame.current_view==='object'&&!Array.isArray(frame.current_view)&&
    (frame.current_view.app_id==null||frame.current_view.app_id===frame.context?.foreground_app_id)&&
    shape(o,{regions:a=>list(a,3,region)&&new Set(a.map(r=>r.zone)).size===a.length,
      weakId:a=>list(a,5,x=>weak.has(x)),scroll:bool,longPress:bool});
  return shape(signals,{source,current,touch30s:o=>shape(o,{prior:touches,current:touches}),
    device:o=>shape(o,{mediaSession:bool,camera:bool,call:bool})});
}
