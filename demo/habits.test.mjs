import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from './engine.mjs';
import { learnHabit, rankHabit } from './habits.mjs';

// 每一天代表一个独立的合成会话。查询词、控件引用和页面版本随会话变化。
const at = (day,sec=0)=>new Date(Date.UTC(2026,11,day,8,0,sec)).toISOString();
function opportunity(day, chosen='播放多', app='video') {
  const map = app==='map', target_id='k'+day, name='查询词'+day;
  const node=(label,operation)=>({label,operation,actions:['tap'],entity_ref:'item'});
  const v={app_id:app,app,app_build:'v1',window:'main',id:'view'+day,page:map?'路线方案':'搜索列表',
    entities:{item:{name,type:map?'目的地':'搜索词'}},
    targets:{[target_id]:map?node('公共交通','route_option'):node('播放多','filter'),
      second:map?node('驾车','route_option'):node('新发布','filter')}};
  const frame={schema_version:1,session:'session'+day,seq:1,revision:0,kind:'user_action',
    event_at:at(day),available_at:at(day),current_view:v,system_actions:['back'],
    action:{type:'tap',label:map?'路线':'搜索',region:name,app_id:app,window:v.window,view:'prev'},
    context:{foreground_app_id:app,user_ref:'local_user',time_slot:'day'}};
  const actual={type:'tap',target_id:v.targets[target_id].label===chosen?target_id:'second',
    app_id:app,window:v.window,view:v.id,label:chosen,region:name};
  const meta={verified:true,verified_at:at(day,2),receipt_id:'receipt'+day};
  return {frame,v,actual,meta,learn:()=>learnHabit([frame],actual,meta),rank:rows=>rankHabit(prepare([frame]),rows)};
}
const videoRows = ()=>[1,2,3].map(day=>opportunity(day).learn());
const now = ()=>opportunity(16);

test('相同场景跨查询词和控件 ID 召回，历史记录只在本机使用',()=>{
  const rows=videoRows();
  const result=now().rank(rows);
  assert.equal(result.source,'personal_L3');
  assert.equal(result.key,'k16');
  assert.equal(result.label,'播放多');
  assert.equal(result.support,3);
  assert.equal(result.total,3);
  assert.doesNotMatch(JSON.stringify(rows),/local_user|session\d|查询词|播放多|receipt\d/);
  assert.doesNotMatch(JSON.stringify(result),/local_user|session\d|查询词|receipt|offered/);
  const mapRows=[1,2,3].map(day=>opportunity(day,'公共交通','map').learn());
  assert.equal(opportunity(16,'公共交通','map').rank(mapRows).label,'公共交通');
  assert.equal(now().rank(mapRows),null);
});

test('跳过未核验、过早回写、前台变化和控件绑定冲突的样本',()=>{
  for (const change of [
    s=>{s.meta.verified=false},s=>{s.meta.verified_at=at(1)},s=>{s.meta.receipt_id=''},
    s=>{s.actual.window='popup'},s=>{s.actual.app_id='map'},s=>{s.actual.view='older'},
    s=>{s.actual.target_id='missing'},s=>{s.actual.operation='open_video'},
    s=>{s.actual.type='edit'},s=>{s.actual.region='同名的另一个结果'},s=>{s.actual.label='其他'},
    s=>{s.frame.context.foreground_app_id='another'},s=>{s.frame.context.personalization=false}
  ]) {
    const s=opportunity(1);
    change(s);
    assert.equal(s.learn(),null);
  }
});

test('用户、入口动作、版本、对象类型或场景不符时不召回，当前明确操作优先',()=>{
  const rows=videoRows();
  for (const change of [
    s=>{delete s.frame.context.user_ref},s=>{s.frame.context.user_ref='another'},
    s=>{s.frame.action.label='已按播放量排序'},s=>{s.frame.action.app_id='other'},
    s=>{s.frame.context.personalization=false},s=>{s.frame.context.explicit_action={target_id:'second'}},
    s=>{s.frame.context.time_slot='night'},s=>{s.frame.context.location_type='出差'},
    s=>{s.v.page='其他列表'},s=>{s.v.app_build='v2'},s=>{s.v.entities.item.type='账号'},
    s=>{s.v.targets.k16.operation='open_video'},s=>{s.v.targets.k16.actions=['long_press']},
    s=>{s.frame.current_view=null}
  ]) {
    const s=now();
    change(s);
    assert.equal(s.rank(rows),null);
  }
  const copied=day=>{
    const s=opportunity(day);
    s.frame.action.type='copy';
    s.frame.action.name_ref=s.v.entities.item.name_ref='q';
    return s;
  };
  const history=[1,2,3].map(day=>copied(day).learn());
  const s=copied(16);
  assert.equal(s.rank(history).label,'播放多');
  s.frame.action.region='请按最新发布排序';
  assert.equal(s.rank(history),null);
});

test('时点严格早于当前输入，拒绝过期、当前会话和未来核验的记录',()=>{
  const base=videoRows().slice(0,2);
  for (const extra of [opportunity(-15).learn(),opportunity(17).learn(),
    {...opportunity(-15).learn(),verified_at:at(15)},
    {...opportunity(3).learn(),verified_at:at(16)}, {...opportunity(3).learn(),session:now().learn().session}]) {
    assert.equal(now().rank([...base,extra]),null);
  }
});

test('修订前的旧页面不能回写，混合会话不能用相同序号覆盖',()=>{
  const s=opportunity(1);
  const updated=structuredClone(s.frame);
  updated.revision=1;
  updated.current_view.id='new_view';
  assert.equal(learnHabit([updated,s.frame],s.actual,s.meta),null);
  const revised={...s.actual,view:'new_view'};
  assert.ok(learnHabit([updated,s.frame],revised,s.meta));
  assert.equal(learnHabit([opportunity(2).frame,updated],revised,s.meta),null);
});

test('回执和会话去重，证据不足或同回执冲突时不投票',()=>{
  const [a,b,c]=videoRows();
  assert.equal(now().rank([a,a,b,b]),null);
  assert.equal(now().rank([a,b,{...c,session:b.session}]),null);
  assert.equal(now().rank([a,b,c,c]).total,3);
  assert.equal(now().rank([a,b,c,opportunity(3,'新发布').learn()]),null);
  assert.equal(now().rank([a,b,c,{...opportunity(4).learn(),receipt:c.receipt}]),null);
});

test('对每项操作只计可选机会，近期连续反例压制旧偏好',()=>{
  const rows=videoRows();
  const missing=opportunity(4,'新发布');
  delete missing.v.targets.k4;
  assert.equal(now().rank([...rows,missing.learn()]).total,3);
  const oneMiss=opportunity(4,'新发布').learn();
  assert.equal(now().rank([...rows,oneMiss]).total,4);
  assert.equal(now().rank([...rows,oneMiss,opportunity(5,'新发布').learn()]),null);
  const many=[1,2,3,4,5,6,7,8].map(day=>opportunity(day).learn());
  const changed=[...many,opportunity(9,'新发布').learn(),opportunity(10,'新发布').learn()];
  assert.equal(now().rank(changed.reverse()),null);
});

test('同一页面有多个同名控件时不猜对象，互斥候选均有充分支持时保留空答',()=>{
  const s=now();
  s.v.entities.other={...s.v.entities.item,name:'另一对象'};
  s.v.targets.extra={...s.v.targets.k16,entity_ref:'other'};
  assert.equal(s.rank(videoRows()),null);
  const separate=[1,2,3,4,5,6].map(day=>{
    const entry=opportunity(day,day<=3?'播放多':'新发布');
    delete entry.v.targets[day<=3?'second':'k'+day];
    return entry.learn();
  });
  assert.equal(now().rank(separate),null);
});
