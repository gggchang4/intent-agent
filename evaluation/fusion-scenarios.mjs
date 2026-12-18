// Independent scripted users, shared synthetic GUI templates. One frozen
// model decision per distinct template, never one model call per session.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {assembleBase,prepare} from '../demo/engine.mjs';
import {invokeLegacy} from '../demo/model.mjs';
import {isCurrent} from '../replay/chain.mjs';

const file = new URL('./fusion-templates.json',import.meta.url);
const epoch = Date.UTC(2026,0,1);
const origin = 'sim_origin', hub = 'sim_hub';
const destinations = [origin, 'sim_maps', 'sim_phone', 'sim_travel', 'sim_inbox'];
const seeds = {dev:0x59153e21, test:0x8b09d277};
const profiles = ['stable','stable','counter','neutral','drift','noisy'];
// Assign a preference slot by the source GUI scenario, never by reading its
// predictions. First three groups share a task. Groups 2 and 4 share an intent.
const groups = [
  {ids:['group-share'], slot:0},
  {ids:['group-route','hm-7-2'], slot:1},
  {ids:['group-call'], slot:2},
  {ids:['hm-6-2','hm-8-2'], slot:3},
  {ids:['hm-6-1','hm-7-1'], slot:0},
  {ids:['parcel-carrier-and-code'], slot:4}
];
const iso = ms => new Date(ms).toISOString();

function state(user,session,seq,app,at) {
  const context = {foreground_app_id:app};
  if (user) context.user_ref = user;
  return {schema_version:1, session, seq, revision:0, event_at:iso(at), available_at:iso(at+50),
    kind:'state_change', action:null, current_view:null, system_actions:[], context};
}

// All labels, entities and IDs below are invented. No archive, user history,
// outcome, scenario ID or scoring field is read by the model-input builder.
function screen(frame,action,page,items,controls) {
  const app_id = frame.context.foreground_app_id;
  const entities = Object.fromEntries(items.map(([type,name,extra],i)=>['e'+i,{type,name,...extra}]));
  const targets = Object.fromEntries(controls.map(([label,operation,index=0],i)=>
    ['k'+i,{label,operation,entity_ref:'e'+index,actions:['tap']}]));
  const [type,label,region,target_id,extra] = action;
  Object.assign(frame,{kind:'user_action',system_actions:['back','switch_app'],
    action:{type,label,region,target_id,app_id,window:'w',view:'v'+(frame.seq-1),match:'scripted',...extra},
    current_view:{app_id,app:app_id===origin?'模拟来源':'模拟工作台',app_build:'sim-1',window:'w',
      id:'v'+frame.seq,page,entities,targets}});
}

const copied = {
  'group-share':'群里等着收 A 餐厅东门店的位置',
  'group-route':'出发前查看去 A 餐厅东门店的路线',
  'group-call':'A 餐厅东门店，电话咨询包间余位'
};

function template(id) {
  const frames = [origin,hub,hub].map((app,i)=>state(null,'template',i+1,app,epoch+i*1000));
  const [first,second,last] = frames;
  if (Object.hasOwn(copied,id)) {
    const name_ref='demo_place';
    screen(first,['copy','复制店名',copied[id],null,{name_ref,conversation_ref:'demo_group'}],'讨论群',[],[]);
    screen(second,['submit','搜索','A 餐厅',null,{name_ref}],'搜索结果',
      [['餐厅门店','A 餐厅',{branch:'东门店',name_ref}]],[['详情','open_place']]);
    screen(last,['tap','详情','A 餐厅·东门店','k0'],'门店详情',
      [['餐厅门店','A 餐厅',{branch:'东门店',name_ref}]],
      [['分享','open_share_panel'],['路线','view_routes'],['电话','call_store']]);
  } else if (id==='parcel-carrier-and-code') {
    screen(second,['tap','乙快递包裹甲有更新','包裹动态',null],'取件提醒',
      [['提醒','乙快递包裹甲']],[['查看我的包裹','open_shipments']]);
    screen(last,['tap','查看我的包裹','乙快递包裹甲','k0'],'全部待收件包裹',
      ['甲快递包裹甲','乙快递包裹乙','乙快递包裹甲'].map(name=>['包裹',name]),
      [0,1,2].map(i=>['追踪进度','view_tracking',i]));
  } else {
    const place = {'hm-6':'甲城东站','hm-7':'乙城海洋馆','hm-8':'丙城南站'}[id.slice(0,4)];
    assert.ok(place);
    const suggestions = id.endsWith('-1');
    screen(suggestions?last:second,['edit','查找地点',place,null],'搜索建议',[['地点',place]],
      [['搜索','search'],[place,'open_place'],['搜周边','nearby_search'],['路线','view_routes']]);
    if (!suggestions && id==='hm-7-2') {
      screen(last,['tap',place,place,'k1'],'景点详情',[['景点',place]],
        [['电话','call_store'],['收藏','favorite'],['分享','open_share_panel'],['导航','start_navigation'],['路线','view_routes']]);
    } else if (!suggestions) {
      screen(last,['tap','路线',place,'k3'],'路线规划 · 火车',[['路线目的地',place]],
        [['火车','route_option'],['客车','route_option'],['高级筛选','filter'],['耗时最短','filter']]);
    }
  }
  return frames;
}

// Hash the actual payload at the common template epoch. Simulation later
// changes only the user, session and absolute time, keeping all gaps intact.
function templates() {
  const byId = new Map();
  for (const id of groups.flatMap(g=>g.ids)) {
    const frames=template(id), ctx=prepare(frames);
    assert.ok(!ctx.request && !ctx.payload.memory.length);
    const hash=createHash('sha256').update(JSON.stringify(ctx.payload)).digest('hex');
    byId.set(id,{frames,ctx,hash});
  }
  return byId;
}

async function captureOne(frames) {
  for (let attempt=0;;attempt++) {
    try { return await invokeLegacy(frames,[]); }
    catch (err) {
      if (attempt>=3 || !/429|已有推理请求/.test(err.message)) throw err;
      await pause(5000*(attempt+1));
    }
  }
}

async function capture() {
  const frozen = {model:null,templates:{}};
  for (const {frames,ctx,hash} of templates().values()) {
    if (Object.hasOwn(frozen.templates,hash)) continue;
    const {model,output:p} = await captureOne(frames);
    assert.ok(model && model!=='local' && isCurrent(p,ctx.last));
    frozen.model ??= model;
    assert.equal(model,frozen.model);
    const actions = p.next_actions.map(a=>ctx.options.find(c=>c.target_id===a.target_id &&
      c.type===a.type && c.operation===a.operation && c.object_id===a.object_id)?.key);
    const proposal = {task:p.current_task?.task_type??null,stage:p.current_task?.stage??null,
      intent:p.user_intents[0]?.intent_type??null,actions,branch:p.next_tasks[0]?.id??null};
    const check = assembleBase(ctx,proposal);
    assert.equal(check.next_tasks.length,p.next_tasks.length);
    assert.equal(check.next_actions.length,p.next_actions.length);
    frozen.templates[hash] = proposal;
    console.log(hash.slice(0,12),model,proposal.task,proposal.stage,proposal.intent);
  }
  writeFileSync(file,JSON.stringify(frozen,null,2)+'\n');
}

function samples() {
  const frozen = JSON.parse(readFileSync(file,'utf8'));
  const byId = templates();
  for (const item of byId.values()) {
    item.proposal = frozen.templates[item.hash];
    assert.ok(item.proposal,'Missing or changed template. Run node evaluation/fusion-scenarios.mjs --capture');
    item.model = frozen.model;
  }
  return byId;
}

function replay({frames:source,proposal,model},user,session,at) {
  const frames = structuredClone(source);
  for (const frame of frames) {
    frame.session = session;
    frame.context.user_ref = user;
    const time = at + (frame.seq-1)*1000;
    frame.event_at = iso(time);
    frame.available_at = iso(time+50);
  }
  return {frames,raw:assembleBase(prepare(frames),proposal),model};
}

export function scenarios(split) {
  if (!Object.hasOwn(seeds,split)) throw Error('Expected dev or test');
  let seed = seeds[split];
  const random = () => ((seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 2**32);
  const pick = items => items[Math.floor(random()*items.length)];
  const inputs = samples(), rows = [];
  for (let u=0; u<24; u++) {
    const user = 'sim-'+split+'-'+String(u+1).padStart(2,'0');
    const kind = profiles[u % profiles.length];
    const apps = [...destinations];
    // Per-user preferences, keeping slot 0 as the conventional direct return.
    for (let i=apps.length-1; i>1; i--) {
      const j = 1+Math.floor(random()*i);
      [apps[i],apps[j]] = [apps[j],apps[i]];
    }
    for (let n=0; n<60; n++) {
      const session = user+'-'+n;
      const at = epoch+n*4*3600000;
      const {ids,slot} = pick(groups), id = pick(ids);
      let target = slot;
      if (kind==='counter' || (kind==='drift' && n>=30)) target = (slot+1)%apps.length;
      if (kind==='neutral') target = Math.floor(random()*apps.length);
      if (kind==='noisy' && random()<0.30) target = (slot+1+Math.floor(random()*(apps.length-1)))%apps.length;
      const next = state(user,session,4,apps[target],at+14000);
      const audit = {verified:true,receipt_id:session+'-script',predicted_at:iso(at+3000),verified_at:next.available_at};
      rows.push({user,...replay(inputs.get(id),user,session,at),next,audit,kind});
    }
  }
  return rows;
}

if (import.meta.main) {
  if (process.argv[2]==='--capture') await capture();
  else console.log('Distinct synthetic inputs:',new Set([...templates().values()].map(t=>t.hash)).size);
}
