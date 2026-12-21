import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare} from '../../demo/engine.mjs';
import {recentChoices} from '../../demo/habits.mjs';
import {refineAdaptive,refineOnline} from '../../demo/refine.mjs';
import {plan} from './plan.mjs';

// 只用首轮预存输出。补丁回放与独立补测分开，修改输入只在内存中进行。
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const archive=read('memory');
const trials=plan.map(p=>read('records/'+p.id));
function sample(id){
  const row=structuredClone(trials.find(r=>r.id===id));
  row.history=archive.slice(0,row.history_size);
  return row;
}
const predict=(r,h=r.history)=>refineOnline(prepare(r.frames,h),r.raw,h);
const choices=r=>recentChoices(prepare(r.frames,r.history),r.history);
const button=(v,label)=>Object.values(v.targets).find(t=>t.label===label);

test('补丁回放 · 16 次首选、任务、意图和转移保持原样，变化仅在两次竞争备选',()=>{
  assert.equal(trials.length,16);
  const changed=[];
  for(const {id} of trials){
    const r=sample(id), {frames,raw,history,adaptive}=r;
    assert.ok(history.every(h=>Date.parse(h.verified_at)<Date.parse(r.observed_at)),id);
    assert.deepEqual(refineAdaptive(prepare(frames,history),raw,history),adaptive,id);
    const out=predict(r), actions=out.next_actions;
    assert.deepEqual(actions[0],adaptive.next_actions[0],id);
    for(const key of ['summary','scene','current_task','user_intents','next_tasks','conditional_tasks'])
      assert.deepEqual(out[key],adaptive[key],id);
    assert.ok(actions.length<=3 && new Set(actions.map(a=>a.target_id)).size===actions.length,id);
    if(out.basis.alternatives){
      changed.push(id);
      assert.equal(out.basis.action,'model');
      assert.equal(out.basis.alternatives,'competing_habits');
    }else assert.deepEqual(out,adaptive,id);
    assert.deepEqual(predict(r,[...archive,...archive].reverse()),out,id+' 未来反馈、重复回执或输入次序影响排序');
  }
  assert.deepEqual(changed.sort(),['f-map-5','f-video-5']);
});

test('竞争备选 · 视频的两个筛选都属于本次搜索词，保留模型首选和原意图',()=>{
  const r=sample('f-video-5'), out=predict(r);
  const [first,...filters]=out.next_actions;
  assert.equal(first.operation,'open_video');
  assert.deepEqual(first.memory_refs,[]);
  assert.deepEqual(filters.map(a=>a.label),['新发布','播放多']);
  assert.deepEqual(filters.map(a=>a.rank),[2,3]);
  assert.equal(new Set(filters.map(a=>a.object_id)).size,1);
  const {v,objects}=prepare(r.frames,r.history);
  for(const f of filters){
    const node=v.targets[f.target_id];
    assert.equal(node.operation,'filter');
    assert.equal(objects[node.entity_ref],f.object_id);
    assert.equal(v.entities[node.entity_ref].name,r.query);
    assert.deepEqual(f.intent_ids,[]);
    assert.equal(f.memory_refs.length,1);
    const hit=out.memory_evidence.find(e=>e.id===f.memory_refs[0]);
    assert.equal(hit.source,'personal_L3');
    assert.equal(hit.key,f.target_id);
    assert.equal(hit.label,f.label);
    assert.equal(hit.support,f.label==='新发布'?3:8);
    assert.equal(hit.total,11);
  }
  assert.equal(out.memory_evidence.length,2);
});

test('竞争备选 · 地图首选已含一个筛选时，只补另一个，保留第二名',()=>{
  const r=sample('f-map-5'), out=predict(r);
  assert.deepEqual(out.next_actions.slice(0,2),r.adaptive.next_actions.slice(0,2));
  const [top,,alt]=out.next_actions;
  assert.equal(top.label,'耗时最短');
  assert.equal(alt.label,'高级筛选');
  assert.equal(alt.object_id,top.object_id);
  assert.equal(out.memory_evidence.length,1);
  assert.deepEqual(alt.memory_refs,[out.memory_evidence[0].id]);
  assert.equal(out.memory_evidence[0].key,alt.target_id);
});

test('竞争备选 · 不混用不同对象，不覆盖有意图或结果约束的动作',()=>{
  for(const edit of [
    r=>{
      const v=r.frames.at(-1).current_view, t=button(v,'播放多');
      v.entities.other={...v.entities[t.entity_ref],name:'另一条搜索'};
      t.entity_ref='other';
    },
    r=>r.raw.next_actions[1].intent_ids=[r.raw.user_intents[0].id],
    r=>r.raw.next_actions[1].expected_result='打开选中的视频'
  ]){
    const r=sample('f-video-5');
    edit(r);
    assert.equal(choices(r).candidates.length,2);
    assert.deepEqual(predict(r),predict(r,[]));
  }
});

test('近期排序 · 一次变化保留原偏好，两种偏好接近时退回模型，持续改变后采用近期偏好',()=>{
  for(const group of ['video','map']){
    const [prior,conflict,recent]=[4,5,6].map(i=>sample('f-'+group+'-'+i));
    assert.equal(predict(prior).basis.action,'verified_habit');
    assert.equal(choices(conflict).leader,null);
    assert.equal(predict(conflict).basis.action,'model');
    const {leader,candidates}=choices(recent), out=predict(recent);
    assert.ok(leader.hit.support<candidates[1].hit.support && leader.recent>candidates[1].recent);
    assert.equal(out.basis.action,'recent_habit');
    assert.equal(out.next_actions[0].label,group==='video'?'新发布':'耗时最短');
    assert.deepEqual(out.next_actions[0].memory_refs,[leader.hit.id]);
  }
});

test('记忆隔离 · 切换用户、混合会话用户或关闭个性化时，不召回任何个人首选或备选',()=>{
  for(const id of ['f-video-2','f-video-5','f-map-5','f-video-6','f-map-7']){
    for(const edit of [
      frames=>frames.forEach(f=>f.context.user_ref='other'),
      frames=>frames[0].context.personalization=false,
      frames=>frames.at(-1).context.personalization=false
    ]){
      const r=sample(id);
      edit(r.frames);
      const out=predict(r);
      assert.deepEqual(choices(r).candidates,[],id);
      assert.deepEqual(out,predict(r,[]),id);
      assert.deepEqual(out.memory_evidence,[],id);
      if(r.phase==='cue')assert.equal(out.basis.action,'query_preference');
    }
    const mixed=sample(id);
    mixed.frames[0].context.user_ref='other';
    assert.deepEqual(choices(mixed).candidates,[],id);
    assert.deepEqual(prepare(mixed.frames).events.map(e=>e.seq),[mixed.frames.at(-1).seq]);
    // The archived reply cites both accounts. It must not be reattached to the new prefix.
    assert.throws(()=>predict(mixed),/缺少事件依据/,id);
  }
});

test('搜索线索 · 已提交且唯一的线索可以覆盖旧偏好，也可在无历史时使用',()=>{
  for(const [id,label] of [['f-video-2','新发布'],['f-video-8','播放多']]){
    const r=sample(id);
    assert.notEqual(choices(r).leader.hit.label,label);
    for(const out of [predict(r),predict(r,[])]){
      assert.equal(out.basis.action,'query_preference');
      assert.equal(out.next_actions[0].label,label);
      assert.deepEqual(out.next_actions[0].memory_refs,[]);
    }
  }
});

test('搜索线索 · 冲突、否定、尚未提交、提交页不符和多个同名入口均不推断排序',()=>{
  const replace=(r,q)=>{
    for(const f of r.frames){
      f.action.region=q;
      for(const e of Object.values(f.current_view.entities))if(e.name===r.query)e.name=q;
    }
  };
  for(const edit of [
    r=>replace(r,'本周播放量过亿的音乐'),
    r=>replace(r,'不想看本周科技新闻'),
    r=>r.frames.at(-1).action.type='edit',
    r=>r.frames.at(-1).action.view='other_view',
    r=>r.frames.at(-1).action.region='另一条搜索',
    r=>{const v=r.frames.at(-1).current_view;v.targets.duplicate={...button(v,'新发布')}}
  ]){
    const r=sample('f-video-2');
    edit(r);
    const out=predict(r,[]);
    assert.equal(out.basis.action,'model');
    assert.deepEqual(out.next_actions,r.base.next_actions);
  }
});
