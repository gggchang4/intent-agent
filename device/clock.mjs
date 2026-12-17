import {connect, apps} from './bridge.mjs';
import {screen, makeFrame, probe, ts} from './probe.mjs';
const d=connect();
const tabs=['闹钟','世界时钟','秒表','计时器'];
const changes=[
 {id:'07-world',from:'闹钟',to:'世界时钟',label:'时钟 · 查看世界时钟',wait:950,proof:'离开闹钟页，进入世界时钟列表'},
 {id:'08-stopwatch',from:'世界时钟',to:'秒表',label:'时钟 · 查看秒表',wait:1200,proof:'出现秒表界面或计次控件'},
 {id:'09-timer',from:'秒表',to:'计时器',label:'时钟 · 查看计时器',wait:800,proof:'出现时长选择器或计时器控件'}
];
function check(o,tab){
 if(o.app!==apps.clock)return false;
 const has=pattern=>o.elements.some(e=>pattern.test(e.node_id||''));
 if(tab==='闹钟')return has(/^alarmWatch$/);
 if(tab==='世界时钟')return !has(/^alarmWatch$/) && (has(/world|city/i)||o.elements.some(e=>e.text==='本地时间'));
 if(tab==='秒表')return has(/stopWatch|secWatch|chronograph/i)||o.elements.some(e=>e.text==='计次'||/^00:00[.:]00/.test(e.text));
 if(tab==='计时器')return has(/timer|countDown/i)||o.elements.some(e=>e.role==='TimePicker');
 return false;
}
try{
 const frames=[];
 let prior=null;
 for(const [i,c] of changes.entries()){
   const o=await d.observe();
   if(!check(o,c.from))throw Error('当前页面未确认 '+c.from);
   const buttons=o.elements.filter(e=>e.clickable&&tabs.includes(e.text)&&e.bounds[1]>o.viewport[1]*.88);
   if(buttons.length!==4)throw Error('底部导航不完整');
   const view=screen(o,'clock',c.from,buttons.map(node=>({node,label:node.text,op:'tab',object:node.text,objectType:'时钟功能'})));
   frames.push(makeFrame('usb-clock',i+1,view,prior?.actual??null,prior?.eventAt??ts()));
   const plan={id:c.id,title:c.label,task:'clock_browse',intent:'explore_clock',label:c.to,delay:c.wait,verification:c.proof};
   prior=await probe(d,view,frames,plan,a=>check(a,c.to),600);
   console.log([...new Set(prior.after.elements.map(e=>e.node_id).filter(n=>/^[a-zA-Z_]{3,35}$/.test(n)))].slice(0,30));
   if(!prior.verified)break;
 }
}finally{d.close()}
