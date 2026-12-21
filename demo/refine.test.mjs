import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assemble,assembleBase,prepare,predict} from './engine.mjs';
import {refine,localProposal} from './refine.mjs';
import {learnHabit} from './habits.mjs';
import {score} from './score.mjs';
import {readReport} from '../evaluation/archive/demo-reports.mjs';

const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
const original=id=>read('../device/results/'+id+'.json');
const replay=()=>read('../device/v2/replay.json').cases;
const live=()=>read('../device/v2/live.json').cases;

test('相同地点的首选路线才产生主任务，备选路线按自己的对象绑定',()=>{
 const src=original('01-map-select'),ctx=prepare(src.frames);
 const route=ctx.options.filter(c=>c.operation==='view_routes');
 const open=ctx.options.find(c=>c.operation==='open_place');
 const p={task:'place_lookup',intent:'other',actions:[open.key,route[1].key]};
 const alt=assemble(ctx,p);
 assert.equal(alt.next_tasks.length,0);
 assert.equal(alt.conditional_tasks[0].via_action_id,alt.next_actions[1].id);
 assert.equal(alt.conditional_tasks[0].object_id,route[1].object_id);
 assert.equal(alt.conditional_tasks[0].intent_id,null);
 const direct=assemble(ctx,{...p,actions:[route[0].key]});
 assert.equal(direct.next_tasks[0].task_type,'route_planning');
 assert.equal(direct.next_tasks[0].state,'candidate');
 assert.equal(direct.user_intents[0].intent_type,'check_route');
 assert.equal(assemble(ctx,{...p,intent:'call_store'}).conditional_tasks.length,0);
});

test('返回列表只降低刚看过的对象，旧窗口结果不重新排序',()=>{
 const r=original('10-direct');
 const first=refine(prepare(r.frames),r.output);
 assert.equal(first.basis.action,'avoid_reopen');
 assert.equal(first.next_actions[0].operation,'view_routes');
 assert.equal(first.next_tasks[0].via_action_id,first.next_actions[0].id);
 r.frames[0].action.region='另一个景点';
 assert.equal(refine(prepare(r.frames),r.output).next_actions[0].operation,'open_place');
 r.frames[0].current_view.id='changed';
 assert.throws(()=>refine(prepare(r.frames),r.output),/过期/);
});

test('上一帧没有页面名称时不推断从详情返回',()=>{
 const r=original('10-direct'), last=r.frames.at(-1);
 const prior={...last,seq:last.seq-1,action:null,kind:'state_change',
   current_view:{...last.current_view,id:'previous',page:'地点详情'}};
 last.action.view=prior.current_view.id;
 const infer=()=>refine(prepare([prior,last]),r.output).next_actions[0].operation;
 assert.equal(infer(),'view_routes');
 for(const page of [undefined,null,7]){
   prior.current_view.page=page;
   assert.equal(infer(),'open_place');
 }
});

test('搜索提交的本地路径须有输入、唯一入口和所对应的查询',async()=>{
 const r=original('04-bili-search');
 const local=await predict(r.frames,[]);
 assert.equal(local.model,'local');
 assert.equal(local.output.next_actions[0].target_id,r.gold.action.target_id);
 const f=r.frames[0];
 f.current_view.targets.duplicate=structuredClone(f.current_view.targets[r.gold.action.target_id]);
 assert.equal(localProposal(prepare(r.frames)),null);
 delete f.current_view.targets.duplicate;
 f.action.region='修改后的输入';
 assert.equal(localProposal(prepare(r.frames)),null);
});

test('位置只影响排序完成后的同类视频，未召回的卡片不能按位置补进榜单',()=>{
 const r=replay()[5], ctx=prepare(r.frames);
 const videos=ctx.options.filter(c=>c.operation==='open_video');
 const proposal={task:'video_watch',intent:'watch_video',actions:[videos[2].key,videos[0].key]};
 const result=assemble(ctx,proposal);
 assert.equal(result.next_actions[0].target_id,videos[0].target_id);
 assert.equal(result.user_intents[0].object_id,result.next_actions[0].object_id);
 assert.equal(assemble(ctx,{...proposal,actions:[videos[2].key,videos[1].key]}).next_actions[0].target_id,videos[2].target_id);
 r.frames.at(-1).action.view='unrelated';
 assert.equal(assemble(prepare(r.frames),proposal).next_actions[0].target_id,videos[2].target_id);
});

test('排序后第一张卡片没有文字标签时保留原顺序',()=>{
 const {frames}=replay()[5];
 const videos=prepare(frames).options.filter(c=>c.operation==='open_video');
 const proposal={task:'video_watch',intent:'watch_video',actions:[videos[2].key,videos[0].key]};
 const first=()=>{
   const ctx=prepare(frames);
   return refine(ctx,assembleBase(ctx,proposal)).next_actions[0].target_id;
 };
 assert.equal(first(),videos[0].target_id);
 for(const label of [undefined,null,7]){
   frames.at(-1).current_view.targets[videos[0].target_id].label=label;
   assert.equal(first(),videos[2].target_id);
 }
});

test('同一视觉前缀，三个独立合成会话后只改变操作排序，历史不进入模型',async()=>{
 const {frames}=replay()[4];
 for(const f of frames)f.context.user_ref='scope-private';
 const v=frames.at(-1).current_view;
 const [id,t]=Object.entries(v.targets).find(([,n])=>n.label==='播放多');
 const history=[1,2,3].map(day=>{
   const prefix=structuredClone(frames);
   for(const f of prefix){
     f.session='generated-'+day;
     for(const key of ['available_at','event_at'])f[key]=new Date(Date.parse(f[key])-day*86400000).toISOString();
   }
   const action={type:'tap',app_id:v.app_id,view:v.id,window:v.window,target_id:id,label:t.label};
   return learnHabit(prefix,action,{receipt_id:'example-'+day,verified:true,
     verified_at:new Date(Date.parse(prefix.at(-1).available_at)+400).toISOString()});
 });
 const before=prepare(frames).payload, key=before.candidates.find(c=>c.operation==='open_video').key;
 const call=async payload=>{
   assert.deepEqual(payload,before);
   assert.doesNotMatch(JSON.stringify(payload),/scope-private|verified_habit|example-/);
   return {model:'fixture',proposal:{task:'video_watch',intent:'watch_video',actions:[key]}};
 };
 const infer=async rows=>(await predict(frames,rows,call)).output;
 assert.equal((await infer(history.slice(1))).next_actions[0].target_id,key);
 const o=await infer(history);
 assert.equal(o.next_actions[0].target_id,id);
 assert.equal(o.memory_evidence[0].support,3);
 assert.deepEqual(o.user_intents[0].memory_refs,[]);
 assert.equal(o.user_intents[0].object_id,o.next_actions[0].object_id);
 assert.equal(o.next_tasks.length,0);
 for(const f of frames)f.context.user_ref='another';
 assert.equal((await infer(history)).next_actions[0].target_id,key);
 frames[0].context.user_ref='scope-private';
 const isolated=await predict(frames,history,async payload=>{
   assert.deepEqual(payload.trajectory,before.trajectory.slice(1));
   return {model:'fixture',proposal:{task:'video_watch',intent:'watch_video',actions:[key]}};
 });
 assert.equal(isolated.output.next_actions[0].target_id,key);
 assert.deepEqual(isolated.output.memory_evidence,[]);
});

test('首选、条件与部分核验分开计分，真机没有未来标注的截点不作负例',()=>{
 const curr=live(),old=replay();
 assert.equal(curr.filter(r=>r.audit.verified).length,5);
 assert.ok(Object.values(curr[2].scores).every(v=>v===null));
 for(const list of [curr,old]){
  assert.equal(list.filter(r=>r.scores.next_task!=null).length,2);
  for(const row of list) {
    for(const t of [...row.output.next_tasks,...row.output.conditional_tasks]){
      const a=row.output.next_actions.find(x=>x.id===t.via_action_id);
      assert.ok(a);
      assert.equal(t.object_id,a.object_id);
    }
  }
 }
});
test('旧版原始输出复用新逻辑后，合成样本不会额外触发独立任务',()=>{
 const cases=['report','holdout'].flatMap(name=>readReport(name).cases);
 for(const r of cases){
   const o=refine(prepare(r.frames,r.memory),r.output,r.memory);
   if(!r.gold.next_task_type)assert.equal(o.next_tasks.length,0,r.id);
   if(r.scores.action)assert.ok(score({...r,output:o}).action,r.id);
 }
});
