import {randomUUID} from 'node:crypto';
import {connect,apps} from '../bridge.mjs';
import {makeFrame,screen,ts} from '../probe.mjs';
import {clockPage,clockTabs,clockView} from './clock.mjs';
import {withDevice} from './capture.mjs';

function clockPlan(o,validation){
  const start=clockPage(o);
  console.log('初始页',start);
  if(!start||clockTabs(o).length!==4)throw Error('未确认时钟初始页');
  const order=validation?['计时器','秒表','世界时钟','闹钟']:['世界时钟','秒表','计时器','闹钟'];
  return {
    labels:order.filter(s=>s!==start).concat(start),
    scene:'时钟功能切换',proof:'目标功能页的特有控件已出现',wait:650,error:'无法核实页签',
    view(o,label){
      const page=clockPage(o);
      if(clockTabs(o).length!==4||!page||page===label)throw Error('页签状态不一致');
      return clockView(o);
    },
    verify:(o,label)=>clockPage(o)===label
  };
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

function calcPlan(o,validation){
  if(value(o)!=='')throw Error('计算器非空，未输入');
  const input=validation?'3.76':'8.25';
  return {
    labels:[...input],scene:'小数输入',proof:'表达式末尾追加对应字符',wait:380,error:'未确认算式变化',
    view(o,label,i){
      if(value(o)!==input.slice(0,i))throw Error('当前表达式与预期不一致');
      return keyboard(o);
    },
    verify:(o,label,i)=>value(o)===input.slice(0,i+1)
  };
}

async function collect(d,mode,validation,{done,measure}){
  if((await d.observe()).app!==apps.home)throw Error('未处于桌面');
  if(mode!=='clock'&&mode!=='calc')return;
  const clock=mode==='clock',prefix=(validation?'v':'h')+(clock?'c-':'n-');
  if(done(prefix+'1'))return;
  let o=await d.launch(mode,clock?1150:1050);
  const plan=clock?clockPlan(o,validation):calcPlan(o,validation);
  const session=randomUUID(),frames=[];
  let prev;
  for(const [i,label] of plan.labels.entries()){
    const view=plan.view(o,label,i);
    frames.push(makeFrame(session,i+1,view,prev?.actual??null,prev?.eventAt??ts()));
    const step={id:prefix+(i+1),scene:plan.scene,label,proof:plan.proof};
    prev=await measure(d,view,frames,step,a=>plan.verify(a,label,i),plan.wait);
    if(!prev.verified)throw Error(plan.error);
    o=prev.after;
  }
}

export function runTools(d,runner,mode,validation){
  return withDevice(d,async device=>{
    try{
      await collect(device,mode,validation,runner);
    }finally{
      const o=await device.observe();
      if([apps.clock,apps.calc].includes(o.app))await device.act('home');
    }
  },runner.finish);
}

if(import.meta.main){
  const runner=await import('./runner.mjs');
  const {shadow,targets}=runner;
  if(shadow&&(targets.length!==1||!['clock','calc'].includes(targets[0])))throw Error('请指定 clock 或 calc');
  await runTools(connect(),runner,shadow?targets[0]:process.argv[2],process.argv.includes('--validation'));
}
