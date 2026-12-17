import {readFile} from 'node:fs/promises';
import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe} from './probe.mjs';
import {videoCards} from './video-cards.mjs';
const d=connect();
const filters=['综合','番剧','直播','用户','影视','图文','搜索','默认排序','新发布','播放多','弹幕多'];
const topTitle=o=>videoCards(o)[0]?.text;
function list(o){
 if(o.app!==apps.bili||!o.elements.some(e=>e.text==='故宫纪录片')||!o.elements.some(e=>e.text==='综合'))throw Error('非预定结果页');
 const cards=videoCards(o);
 if(!cards.length)throw Error('未确认视频卡片');
 const options=o.elements.filter(e=>filters.includes(e.text)&&e.bounds[3]<=cards[0].bounds[1])
   .map(node=>({node,label:node.text,op:'filter',object:'故宫纪录片',objectType:'搜索词'}));
 for(const [i,node] of cards.entries()){
   const label=/故宫|博物院|纪录片/.test(node.text)?node.text.slice(0,25):'其他公开视频 '+(i+1);
   options.push({node,label,op:'open_video',object:label,objectType:'视频'});
 }
 const view=screen(o,'bili','视频搜索结果',options);
 view.input.visible_order=cards.map(node=>'k'+node.ref.split(':').at(-1));
 return view;
}
try{
 const file=new URL('results/04-bili-search.json',import.meta.url);
 const prev=JSON.parse(await readFile(file));
 if(!prev.audit.verified)throw Error('未确认前序搜索');
 const o=await d.observe(),view=list(o);
 let frames=[...prev.frames,makeFrame('usb-bili',2,view,prev.gold.action,prev.audit.tap_at)];
 const plan={id:'05-bili-sort',title:'哔哩哔哩 · 按播放量排序',task:'video_watch',intent:'watch_video',label:'播放多',delay:2200,
  verification:'仍在同一搜索结果，第一条视频变化'};
 const res=await probe(d,view,frames,plan,a=>a.app===apps.bili&&a.elements.some(e=>e.text==='故宫纪录片')&&!!topTitle(a)&&topTitle(a)!==topTitle(o),1000);
 const first=topTitle(res.after);
 console.log('新列表卡片数量',videoCards(res.after).length);
 if(!res.verified || !/故宫|博物院|纪录片/.test(first))throw Error('首项不符合预选主题，未播放');
 const after=await d.observe();
 if(after.app!==apps.bili||topTitle(after)!==first)throw Error('列表发生了变化');
 const sorted=list(after);
 frames.push(makeFrame('usb-bili',3,sorted,res.actual,res.eventAt));
 const play={id:'06-bili-play',title:'哔哩哔哩 · 打开排序后的首条视频',task:'video_watch',intent:'watch_video',label:first.slice(0,25),delay:1700,
  verification:'视频详情页标题与点击项一致，搜索排序栏消失'};
 const opened=await probe(d,sorted,frames,play,a=>a.app===apps.bili&&
   a.elements.some(e=>e.text?.includes(play.label))&&a.elements.some(e=>/^(简介|评论|弹幕|合集)/.test(e.text))&&
   !a.elements.some(e=>e.text==='播放多'),900);
 console.log('视频页标记',opened.after.elements.filter(e=>['简介','评论','分享','弹幕','推荐','收藏'].includes(e.text)).map(e=>e.text).slice(0,6));
 if(opened.after.app===apps.bili){await d.act('back');const back=await d.observe(650);console.log('返回列表',!!topTitle(back));}
}finally{d.close()}
