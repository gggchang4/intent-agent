import {randomUUID} from 'node:crypto';
import {connect,apps} from '../bridge.mjs';
import {makeFrame,screen,ts} from '../probe.mjs';
import {measure,done} from './measure.mjs';
const d=connect();
const validation=process.argv.includes('--validation');
const code=validation?'v':'h';
const tabs=['闹钟','世界时钟','秒表','计时器'];
function active(o){
 if(o.app!==apps.clock)return null;
 const match=re=>o.elements.some(e=>re.test(e.node_id??''));
 if(match(/^alarmWatch$/))return '闹钟';
 if(match(/stopWatch|secWatch|chronograph/i)||o.elements.some(e=>e.text==='计次'||/^00:00[.:]00/.test(e.text)))return '秒表';
 if(match(/timer|countDown/i)||o.elements.some(e=>e.role==='TimePicker'))return '计时器';
 if(match(/world|city/i)||o.elements.some(e=>e.text==='本地时间'))return '世界时钟';
 return null;
}
async function clock(){
 let o=await d.launch('clock',1150);
 const buttons=o=>o.elements.filter(e=>e.clickable&&tabs.includes(e.text)&&e.bounds[1]>o.viewport[1]*.88);
 const start=active(o);
 console.log('初始页',start);
 if(!start||buttons(o).length!==4)throw Error('未确认时钟初始页');
 const choices=(validation?['计时器','秒表','世界时钟','闹钟']:['世界时钟','秒表','计时器','闹钟']).filter(s=>s!==start).concat(start);
 const session=randomUUID(),frames=[];
 let prev;
 for(const [i,label] of choices.entries()){
  const view=screen(o,'clock',active(o),buttons(o).map(node=>({node,label:node.text,op:'tab',object:node.text,objectType:'时钟功能'})));
  if(buttons(o).length!==4||!active(o)||active(o)===label)throw Error('页签状态不一致');
  frames.push(makeFrame(session,i+1,view,prev?.actual??null,prev?.eventAt??ts()));
  prev=await measure(d,view,frames,{id:code+'c-'+(i+1),scene:'时钟功能切换',label,proof:'目标功能页的特有控件已出现'},a=>active(a)===label,650);
  if(!prev.verified)throw Error('无法核实页签');
  o=prev.after;
 }
}
const value=o=>o.app===apps.calc?o.elements.find(e=>e.node_id==='id_global_exp')?.text:null;
function keyboard(o){
 const entries=[];
 for(const node of o.elements.filter(e=>e.clickable&&e.role==='Button'&&/^keyCode_/.test(e.node_id))){
  const [x,y,x2,y2]=node.bounds;
  const child=o.elements.find(e=>e.role==='Text'&&/^[0-9.%]$/.test(e.text)&&x<=e.bounds[0]&&y<=e.bounds[1]&&x2>=e.bounds[2]&&y2>=e.bounds[3]);
  if(!child)continue;
  entries.push({node,label:child.text,op:child.text==='.'?'decimal':child.text==='%'?'operator':'digit',object:'当前算式',objectType:'算式'});
 }
 if(entries.length!==12)throw Error('未定位数字、百分号和小数点');
 return screen(o,'calc','计算器键盘',entries);
}
async function calc(){
 let o=await d.launch('calc',1050);
 const input=validation?'3.76':'8.25',frames=[],session=randomUUID();
 if(value(o)!=='')throw Error('计算器非空，未输入');
 let prev;
 for(const [i,label] of [...input].entries()){
  if(value(o)!==input.slice(0,i))throw Error('当前表达式与预期不一致');
  const view=keyboard(o);
  frames.push(makeFrame(session,i+1,view,prev?.actual??null,prev?.eventAt??ts()));
  prev=await measure(d,view,frames,{id:code+'n-'+(i+1),scene:'小数输入',label,proof:'表达式末尾追加对应字符'},a=>value(a)===input.slice(0,i+1),380);
  if(!prev.verified)throw Error('未确认算式变化');
  o=prev.after;
 }
}
try{
 const o=await d.observe();
 if(o.app!==apps.home)throw Error('未处于桌面');
 const mode=process.argv[2];
 if(mode==='clock'&&!done(code+'c-1'))await clock();
 if(mode==='calc'&&!done(code+'n-1'))await calc();
}finally{
 try{const o=await d.observe();if([apps.clock,apps.calc].includes(o.app))await d.act('home')}finally{d.close()}
}
