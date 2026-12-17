import {randomUUID} from 'node:crypto';
import {connect,apps} from '../bridge.mjs';
import {screen,makeFrame,ts,tapFact,planTarget} from '../probe.mjs';
import {videoCards,videoLayout} from '../video-cards.mjs';
import {withDevice} from './capture.mjs';
import {measure,done,targets,finish} from './runner.mjs';

// 点击计划只由驱动读取。首张可确认主题、无广告标记的公开卡片才可尝试打开。
const plans=[
  ['鸟类纪录片','弹幕多',/鸟|候鸟|飞禽|猛禽|鹦鹉|丹顶鹤|鹰|白鹭/],
  ['草原纪录片','新发布',/草原|草场|草甸|呼伦贝尔|大草原|牧场|草地/],
  ['深海纪录片','播放多',/深海|海底|海洋|深渊|海沟/],
  ['恐龙世界纪录片',null,/恐龙|侏罗纪|白垩纪|霸王龙|史前星球/],
  ['企鹅纪录片','弹幕多',/企鹅|南极/],
  ['蜜蜂纪录片','播放多',/蜜蜂|蜂群|蜂巢|蜂王/],
  ['冰川纪录片','新发布',/冰川|冰山|冰原|冰河/],
  ['长城纪录片',null,/长城|山海关|嘉峪关/]
];
const known=new Set(['今日科学新闻',...plans.map(([q])=>q)]);
const filters=['综合','番剧','直播','用户','影视','图文','搜索','默认排序','新发布','播放多','弹幕多'];
const bili=o=>o.app===apps.bili;
const has=(o,...words)=>words.every(t=>o.elements.some(e=>e.text===t));
const results=(o,q)=>bili(o)&&has(o,q,'综合','播放多','新发布')&&videoCards(o).length>=2;
const field=o=>o.elements.find(e=>e.role==='TextInput'&&e.bounds[1]<o.viewport[1]*.11);
const reject=/广告|直播|推广|下载|安装|立即购买|立即预约|带货|商品|购物|付费|大会员|试看|领取|限时|优惠券|课程|抽奖|合集购买/;
const contains=([l,t,r,b],[x,y,u,v])=>x>=l-1&&y>=t-1&&u<=r+1&&v<=b+1;

async function tap(d,node,wait){
  if(!node?.ref)throw Error('未确认可交互的搜索控件');
  await d.act('tap',{target:node.ref});
  return d.observe(wait);
}
async function form(d,o,q){
  if(o.app===apps.home)o=await d.launch('bili',1250);
  if(!bili(o))throw Error('不在视频应用');
  if(!field(o)){
    const words=o.elements.filter(n=>known.has(n.text)&&n.clickable&&n.bounds[1]<o.viewport[1]*.11);
    if(words.length!==1)throw Error('未找到唯一的已知搜索入口');
    o=await tap(d,words[0],380);
  }
  if(!bili(o)||!field(o))throw Error('未见视频搜索输入框');
  if(field(o).text){
    if(!known.has(field(o).text))throw Error('搜索框包含其他内容，未修改');
    const f=field(o);
    const clear=o.elements.filter(e=>e.role==='Image'&&e.clickable&&Math.abs(e.bounds[0]-f.bounds[2])<=3&&e.bounds[1]<o.viewport[1]*.1);
    if(clear.length!==1)throw Error('未见唯一清空入口');
    o=await tap(d,clear[0],330);
  }
  if(!bili(o)||field(o)?.text!=='')throw Error('搜索框未清空');
  const at=ts();
  await d.act('input_text',{text:q});
  o=await d.observe(700);
  if(!bili(o)||field(o)?.text!==q)throw Error('未核实搜索内容');
  const entries=o.elements.filter(n=>n.role==='Text'&&n.bounds[1]<o.viewport[1]*.74&&
      (n.text==='搜索'||(n.text?.startsWith(q)&&/^[\u4e00-\u9fa5A-Za-z0-9]{0,12}$/.test(n.text.slice(q.length)))))
    .map(node=>({node,label:node.text,op:node.text==='搜索'?'search':'suggestion',object:node.text==='搜索'?q:node.text,objectType:'视频关键词'}));
  return {view:screen(o,'bili','搜索建议',entries),at};
}

function list(o,q,topic){
  if(!results(o,q))throw Error('搜索页与当前关键词不匹配');
  const cards=videoCards(o);
  const entries=o.elements.filter(n=>filters.includes(n.text)&&n.bounds[3]<=cards[0].bounds[1])
    .map(node=>({node,label:node.text,op:'filter',object:q,objectType:'搜索词'}));
  for(const [i,node] of cards.entries()){
    const label=(topic.test(node.text)||node.text.includes('纪录片'))?node.text.slice(0,25):'其他公开视频 '+(i+1);
    entries.push({node,label,op:'open_video',object:label,objectType:'视频'});
  }
  const view=screen(o,'bili','视频搜索结果',entries);
  view.input.visible_order=cards.map(n=>'k'+n.ref.split(':').at(-1));
  return view;
}

function firstPublic(o,topic){
  const layout=videoLayout(o);
  return videoCards(o).find(n=>{
    if(!topic.test(n.text)||n.text.trim().length<5||reject.test(n.text))return false;
    const row=layout.rows.find(b=>contains(b,n.bounds));
    return row&&row[3]<o.viewport[1]&&row[3]-row[1]>100&&
      !o.elements.some(e=>contains(row,e.bounds)&&reject.test(e.text||''));
  });
}
async function one(d,o,num){
  const [q,sort,topic]=plans[num-1],prefix='hv-'+num,session=randomUUID(),frames=[];
  if(done(prefix+'-open'))return o;
  const {view:input,at}=await form(d,o,q);
  const step=async(view,previous,suffix,scene,label,entity,proof,verify,wait)=>{
    const id=prefix+'-'+suffix;
    const action=previous?.actual??{type:'edit',target_id:'input',label:'搜索',region:q,
      app_id:apps.bili,window:'bili_main',view:'search',match:'hdc_input'};
    frames.push(makeFrame(session,frames.length+1,view,action,previous?.eventAt??at));
    if(!done(id))return measure(d,view,frames,{id,scene,label,entity,proof},verify,wait);
    // 中断后恢复路径，已归档的步骤不再预测或写入记忆。
    if(suffix==='open')throw Error('不重复打开已测试的视频');
    const key=planTarget(view,label,entity),eventAt=ts();
    let after=await tap(d,view.nodes[key],wait);
    if(!verify(after))after=await d.observe(1000);
    return {after,actual:tapFact(view,key),eventAt,verified:verify(after)};
  };
  let prior=await step(input,null,'search','视频搜索提交','搜索',q,
    '同一搜索词出现综合、排序入口和至少两张视频卡片',a=>results(a,q),1050);
  if(!prior.verified)throw Error('未核实视频搜索结果');
  if(sort){
    const old=videoCards(prior.after).slice(0,3).map(n=>n.text);
    prior=await step(list(prior.after,q,topic),prior,'sort','视频结果排序',sort,q,
      '同一搜索词下，排序前后前三张卡片发生变化',
      a=>results(a,q)&&videoCards(a).slice(0,3).some((n,i)=>n.text!==old[i]),950);
    if(!prior.verified)throw Error('未核实视频排序结果');
  }
  const first=firstPublic(prior.after,topic);
  if(!first){
    console.log(prefix+'-open 跳过，未找到可确认主题的公开卡片');
    return prior.after;
  }
  const selected=list(prior.after,q,topic), label=first.text.slice(0,25);
  const id=planTarget(selected,label,label);
  if(selected.nodes[id].ref!==first.ref)throw Error('标题与当前控件不匹配');
  let after;
  try{
    const opened=await step(selected,prior,'open',sort?'排序后打开视频':'直接打开视频',label,label,
      '同一标题在视频详情页可见，出现简介或评论，排序栏消失',
      a=>bili(a)&&!has(a,'播放多')&&(has(a,'简介')||has(a,'评论'))&&
        a.elements.some(e=>e.bounds[1]<a.viewport[1]*.65&&e.text?.includes(first.text.slice(0,20))),1050);
    after=opened.after;
  }finally{
    after??=await d.observe();
    if(bili(after)&&!results(after,q)){
      await d.act('back');
      after=await d.observe(650);
    }
  }
  if(!results(after,q))throw Error('返回视频列表未确认');
  return after;
}

const ids=targets;
if(!ids.length||ids.some(id=>!(process.argv.includes('--validation')?['5','6','7','8']:['1','2','3','4']).includes(id))||new Set(ids).size!==ids.length)
  throw Error('使用 node.exe device/hierarchy/videos.mjs 1 2 3 4，可指定单项');
await withDevice(connect(),async d=>{
  let o=await d.observe();
  for(const id of ids){
    console.log('视频主题',id,plans[id-1][0]);
    o=await one(d,o,id);
  }
  if(bili(o))await d.act('home');
},finish);
