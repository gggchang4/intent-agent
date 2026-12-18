import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {apps} from '../device/bridge.mjs';
import {assembleBase,prepare} from '../demo/engine.mjs';
import {isCurrent} from '../replay/chain.mjs';

const file = new URL('./fusion-phone.json',import.meta.url);
const user = 'map-phone';
const iso = ms => new Date(ms).toISOString();

// Only public control labels, relative times, typed model choices and the
// independently verified outcome. Never export receipt IDs or page dumps.
function compact({frames,raw,model,next,audit,model_ms,phase},origin) {
  const [a,b] = frames;
  assert.equal(frames.length,2);
  assert.equal(a.context.foreground_app_id,apps.home);
  assert.equal(b.context.foreground_app_id,apps.map);
  assert.ok(isCurrent(raw,b) && !raw.basis && raw.as_of===b.available_at);
  assert.ok(audit.verified && audit.execution_status==='succeeded' && audit.receipt_id);
  assert.ok(next.seq===3 && next.session===b.session && model==='deepseek-flash');
  assert.ok(b.available_at <= audit.predicted_at && audit.predicted_at < next.event_at &&
    next.available_at <= audit.verified_at);
  const after = ['home','calc'].find(name=>apps[name]===next.context.foreground_app_id);
  assert.ok(after);
  const view = b.current_view;
  assert.ok(['地点详情','路线规划'].includes(view.page));
  const controls = Object.values(view.targets).map(t => [t.label,t.operation]);
  const keys = Object.keys(view.targets);
  const offset = t => Date.parse(t)-origin;
  const times = [...frames,next].map(f => [offset(f.event_at),offset(f.available_at)]);
  const actions = raw.next_actions.map(a => a.target_id==null ? a.type : keys.indexOf(a.target_id));
  assert.ok(actions.every(a=>typeof a==='string'||a>=0));
  assert.equal(raw.suspended_tasks.length,0);
  const task = raw.current_task, intent = raw.user_intents[0];
  return {phase,times,predicted:offset(audit.predicted_at),verified:offset(audit.verified_at),
    model_ms,page:view.page,controls,task:task?.task_type ?? null,stage:task?.stage ?? null,
    intent:intent?.intent_type ?? null,actions,branch:raw.next_tasks[0]?.id ?? null,after};
}

function restore(r,i) {
  const session = 'map-'+(i+1);
  const time = n => iso(Date.UTC(2026,11,17)+n);
  const frame = (index,app) => ({schema_version:1,session,seq:index+1,revision:0,
    event_at:time(r.times[index][0]),available_at:time(r.times[index][1]),
    kind:'state_change',action:null,current_view:null,context:{foreground_app_id:app,user_ref:user},
    system_actions:['back','switch_app']});
  const frames = [frame(0,apps.home),frame(1,apps.map)];
  const key = n=>'k'+n;
  frames[1].current_view = {app_id:apps.map,app:'高德地图',app_build:'harmony-usb',window:'map_main',
    id:'visit'+i,page:r.page,entities:{e1:{name:'公开测试地点',type:r.page==='地点详情'?'地点':'路线目的地'}},
    targets:Object.fromEntries(r.controls.map(([label,operation],j) =>
      [key(j),{label,actions:['tap'],operation,entity_ref:'e1'}]))};
  const raw = assembleBase(prepare(frames),{task:r.task,stage:r.stage,intent:r.intent,
    actions:r.actions.map(a=>typeof a==='number'?key(a):a),branch:r.branch,start:2,evidence:[2]});
  return {user,frames,raw,model:'deepseek-flash',model_ms:r.model_ms,phase:r.phase,
    next:frame(2,apps[r.after]),audit:{verified:true,receipt_id:session+'-verified',
      execution_status:'succeeded',predicted_at:time(r.predicted),verified_at:time(r.verified)}};
}

export function phoneSamples() {
  return JSON.parse(readFileSync(file,'utf8')).map(restore);
}

if (import.meta.main) {
  const folder = process.argv[2];
  const trials = readdirSync(folder).filter(n=>/^row-\d\d\.json$/.test(n)).sort()
    .map(n=>JSON.parse(readFileSync(join(folder,n),'utf8')));
  assert.equal(new Set(trials.map(t=>t.audit.receipt_id)).size,trials.length);
  const origin = Date.parse(trials[0].frames[0].event_at);
  const rows = trials.map(t=>compact(t,origin));
  rows.forEach((r,i)=>{
    const rebuilt = restore(r,i);
    const signature = raw => [raw.current_task?.task_type,raw.current_task?.stage,raw.user_intents[0]?.intent_type,
      raw.next_actions.map(a=>[a.type,a.operation,a.label]),raw.next_tasks.map(t=>t.task_type)];
    assert.deepEqual(signature(rebuilt.raw),signature(trials[i].raw));
  });
  console.log('[\n'+rows.map(r=>'  '+JSON.stringify(r)).join(',\n')+'\n]');
}
