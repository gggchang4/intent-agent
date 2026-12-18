// Protocol replay. Keep real event times and public clock controls, replace
// device-specific observation/receipt IDs before writing a portable fixture.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {apps} from '../device/bridge.mjs';
import {learnRow,predictPair} from '../device/hierarchy/paired.mjs';
import {forecast} from '../demo/engine.mjs';

const fixture=new URL('./paired-device.json',import.meta.url);
const names=new Map(['home','clock','calc'].map(k=>[apps[k],k]));
const clockTabs=['闹钟','世界时钟','秒表','计时器'];
const time=t=>new Date(t).toISOString();

function compact(row){
  const {frames:[a,b,c],next,prediction,audit}=row;
  const from=b.current_view,to=c.current_view,act=c.action;
  assert.equal(a.context.foreground_app_id,apps.home);
  assert.equal(b.context.foreground_app_id,apps.clock);
  assert.equal(c.context.foreground_app_id,apps.clock);
  assert.ok(audit.verified&&audit.receipt_id);
  assert.equal(act.match,'hdc_tree');
  assert.equal(act.view,from.id);
  assert.equal(from.targets[act.target_id].operation,'tab');
  assert.equal(from.targets[act.target_id].label,to.page);
  assert.ok(clockTabs.includes(from.page)&&clockTabs.includes(to.page));
  for(const v of [from,to])assert.deepEqual(Object.values(v.targets).map(t=>t.label).sort(),[...clockTabs].sort());
  const top=p=>p.top?names.get(p.top):null;
  return {learn:row.learn,times:[a,b,c,next].map(f=>[Date.parse(f.event_at),Date.parse(f.available_at)]),
    before:from.page,selected:to.page,after:names.get(next.context.foreground_app_id),
    live:[top(prediction.path),top(prediction.semantic)],ms:[prediction.path.ms,prediction.semantic.ms]};
}

export function restore(row,i){
  const session='trial-'+i;
  const view=(page,id)=>({app_id:apps.clock,app:'时钟',id,window:'clock_main',app_build:'harmony-usb',page,
    entities:Object.fromEntries(clockTabs.map((name,j)=>['e'+j,{name,type:'时钟功能'}])),
    targets:Object.fromEntries(clockTabs.map((label,j)=>['t'+j,{operation:'tab',actions:['tap'],label,entity_ref:'e'+j}]))});
  const frame=(seq,app,current_view=null,action=null)=>{
    const [event,ready]=row.times[seq-1];
    return {schema_version:1,session,seq,revision:0,kind:action?'user_action':'state_change',action,current_view,
      event_at:time(event),available_at:time(ready),context:{user_ref:'paired-device',foreground_app_id:app},
      system_actions:['back','switch_app']};
  };
  const b=view(row.before,'before'),c=view(row.selected,'active');
  const a={type:'tap',app_id:apps.clock,window:b.window,view:b.id,target_id:'t'+clockTabs.indexOf(c.page),
    label:c.page,region:c.page,match:'hdc_tree'};
  const frames=[frame(1,apps.home),frame(2,apps.clock,b),frame(3,apps.clock,c,a)];
  return {frames,next:frame(4,apps[row.after]),audit:{verified:true,receipt_id:session}};
}

export function review(rows=JSON.parse(readFileSync(fixture,'utf8'))){
  assert.equal(rows.length,14);
  const history=[],trials=[];
  for(const [i,row] of rows.entries()){
    assert.equal(row.learn,i<6);
    const {frames,next,audit}=restore(row,i);
    assert.ok(['home','calc'].includes(row.after));
    if(row.learn){
      history.push(...learnRow({frames,next,audit}));
      continue;
    }
    const before=forecast(frames.slice(0,2),{foregroundHistory:history});
    assert.ok(!before.foreground_forecast.transition_evidence);
    const {path,semantic}=predictPair(frames,history);
    const top=[names.get(path.top),names.get(semantic.top)];
    trials.push({tab:row.selected,actual:row.after,live:row.live,replay:top,
      prior:names.get(before.foreground_forecast.destinations[0].app_id),matched:semantic.evidence?.matched});
  }
  const labelled=trials.filter(t=>t.actual!=='home');
  const count=fn=>labelled.filter(fn).length;
  const scores=field=>({
    path:count(t=>t[field][0]===t.actual),semantic:count(t=>t[field][1]===t.actual),
    gain:count(t=>t[field][0]!==t.actual&&t[field][1]===t.actual),
    loss:count(t=>t[field][0]===t.actual&&t[field][1]!==t.actual)
  });
  return {training:6,n:labelled.length,unscorable:trials.length-labelled.length,replay:scores('replay'),
    beforeTap:count(t=>t.prior===t.actual),trials};
}

if(import.meta.main){
  if(process.argv[2]==='--compact'){
    const dir=process.argv[3];
    const rows=readdirSync(dir).filter(n=>/^pair-\d\d\.json$/.test(n)).sort()
      .map(n=>compact(JSON.parse(readFileSync(join(dir,n),'utf8'))));
    review(rows);
    console.log('[\n'+rows.map(row=>'  '+JSON.stringify(row)).join(',\n')+'\n]');
  }else if(process.argv[2]==='--example'){
    const rows=JSON.parse(readFileSync(fixture,'utf8'));
    const history=rows.slice(0,6).flatMap((row,i)=>learnRow(restore(row,i)));
    const {frames}=restore(rows[6],6);
    writeFileSync(new URL('../doc/agent1-transition.example.json',import.meta.url),
      JSON.stringify({frames,memory:[],foregroundHistory:history},null,2)+'\n');
  }else console.log(JSON.stringify(review(),null,2));
}
