import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe,ts} from './probe.mjs';
import {videoCards} from './video-cards.mjs';

const query='宇宙纪录片';
const filters=['综合','番剧','直播','用户','影视','图文','搜索','默认排序','新发布','播放多','弹幕多'];
const isResult=o=>o.app===apps.bili && [query,'综合','播放多'].every(t=>o.elements.some(e=>e.text===t)) &&
  videoCards(o).length>=2;
const publicTopic=t=>/宇宙|太空|科学|天文|星系|纪录片/.test(t) && !/广告|直播|推广/.test(t);
function list(o){
 if(!isResult(o))throw Error('未确认目标搜索结果');
 const cards=videoCards(o);
 const entries=o.elements.filter(e=>filters.includes(e.text)&&e.bounds[3]<=cards[0].bounds[1])
  .map(node=>({node,label:node.text,op:'filter',object:query,objectType:'搜索词'}));
 for(const [i,node] of cards.entries()){
   const label=publicTopic(node.text)?node.text.slice(0,25):'其他公开视频 '+(i+1);
   entries.push({node,label,op:'open_video',object:label,objectType:'视频'});
 }
 const view=screen(o,'bili','视频搜索结果',entries);
 view.input.visible_order=cards.map(n=>'k'+n.ref.split(':').at(-1));
 return view;
}
const d=connect(),frames=[];
async function step(view,previous,id,title,label,delay,verification,verify) {
 const action=previous?.actual??{type:'edit',target_id:'input',label:'搜索',region:query,app_id:apps.bili,window:'bili_main',view:'search',match:'hdc_input'};
 frames.push(makeFrame('fresh-video',frames.length+1,view,action,previous?.eventAt??ts()));
 const plan={iteration:2,id,title,task:'video_watch',intent:'watch_video',label,delay,verification};
 const result=await probe(d,view,frames,plan,verify,1000);
 if(!result.verified)throw Error('未通过核验 '+id);
 return result;
}
try{
 const o=await d.observe();
 if(o.app!==apps.bili||!o.elements.some(e=>e.role==='TextInput'&&e.text===query))throw Error('未确认查询词');
 const entries=o.elements.filter(e=>e.bounds[1]<o.viewport[1]*.61 && e.role==='Text' &&
   (e.text==='搜索'|| /^宇宙纪录片[\u4e00-\u9fa5A-Za-z0-9]{0,10}$/.test(e.text))).map(node=>({
   node,label:node.text,op:node.text==='搜索'?'search':'suggestion',object:node.text==='搜索'?query:node.text,objectType:'视频关键词'}));
 const submit=await step(screen(o,'bili','搜索建议',entries),null,'01-search','哔哩哔哩 · 搜索宇宙纪录片','搜索',800,
   '同一查询出现综合、排序入口和至少两张视频卡片',isResult);
 const initial=videoCards(submit.after)[0].text;
 const sorted=await step(list(submit.after),submit,'02-sort','哔哩哔哩 · 按播放量排序','播放多',1450,
   '同一查询下首个视频标题发生变化',o=>isResult(o)&&videoCards(o)[0].text!==initial);
 const first=videoCards(sorted.after)[0].text;
 if(!publicTopic(first))throw Error('首条视频与测试主题不符');
 const selected=list(sorted.after);
 try{
  await step(selected,sorted,'03-open','哔哩哔哩 · 打开排序后首条视频',first.slice(0,25),1350,
   '标题匹配且出现简介或评论',o=>o.app===apps.bili&&o.elements.some(n=>n.text?.includes(first.slice(0,20)))&&
    o.elements.some(e=>['简介','评论'].includes(e.text))&&!o.elements.some(e=>e.text==='播放多'));
 }finally{
  const a=await d.observe();
  if(a.app===apps.bili && !isResult(a) && a.elements.some(n=>n.text?.includes(first.slice(0,20))||['简介','评论'].includes(n.text))) {
    await d.act('back');
    console.log('返回结果列表',isResult(await d.observe(450)));
  }
 }
} finally {d.close()}
