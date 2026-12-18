import test from 'node:test';
import assert from 'node:assert/strict';
import {baselineIndex} from './unseen-baselines.mjs';

const pool = Object.freeze(['A','C','D','E']);
const raw = (intent='other',stage='details') => ({
  current_task:{task_type:'place_lookup',stage}, user_intents:[{intent_type:intent}]
});

function visit(i,region='北京南站',op='open_place') {
  const at = n => new Date(Date.UTC(2026,0,1)+i*10000+n).toISOString();
  const frames = ['A','B','B'].map((app,index) => ({
    schema_version:1,session:'s'+i,seq:index+1,revision:0,
    event_at:at(index*1000),available_at:at(index*1000+10),
    context:{user_ref:'owner',foreground_app_id:app},action:null,current_view:null
  }));
  const common = {app_id:'B',app_build:'v1',window:'main'};
  frames[1].current_view = {...common,id:'before',page:'列表',targets:{k:{actions:['tap'],operation:op}}};
  frames[2].current_view = {...common,id:'after',page:'详情',targets:{}};
  frames[2].action = {type:'tap',app_id:'B',window:'main',view:'before',target_id:'k',label:'查看',region};
  return frames;
}

test('同页、逐步轨迹、模糊检索与任务阶段意图三元组分别投票，other 仍参与', () => {
  const index = baselineIndex();
  index.observe(visit(0),raw(),'D');
  index.observe(visit(1,'长城'),raw('check_route'),'C');
  index.observe(visit(2,'故宫'),raw('other','results'),'C');
  const {page,exact,nearest,semantic} = index.rank(visit(3,'北京南站北出口'),raw(),pool);
  assert.deepEqual(page,{ids:['C','D','A','E'],matched:3});
  assert.deepEqual(exact,{ids:pool,matched:0});
  assert.equal(nearest.ids[0],'D');
  assert.deepEqual(semantic,{ids:['D','A','C','E'],matched:1});
});

test('没有模型输出时按原始交互检索，按旧树操作消歧，平票沿用原序', () => {
  const index = baselineIndex();
  index.observe(visit(1),null,'D');
  index.observe(visit(2,'北京南站','view_routes'),null,'C');
  const {page,exact,nearest,semantic} = index.rank(visit(3),null,pool);
  assert.deepEqual(exact,{ids:['C','D','A','E'],matched:2});
  assert.deepEqual(page,exact);
  assert.deepEqual(nearest,{ids:['D','C','A','E'],matched:2});
  assert.deepEqual(semantic,{ids:pool,matched:0});
});

test('末页控件和实体只影响模糊检索，更换局部 ID 不影响得分', () => {
  const screen = (i,key,control,entity) => {
    const frames = visit(i);
    Object.assign(frames.at(-1).current_view,{targets:{[key]:control},entities:{[key]:entity}});
    return frames;
  };
  for (const [control,entity] of [
    [{label:'开始导航'},{}], [{operation:'navigate'},{}], [{},{type:'出行方案'}], [{},{name:'新街口'}]
  ]) {
    const index = baselineIndex();
    index.observe(screen(1,'old',control,entity),null,'D');
    index.observe(screen(2,'new',{},{}),null,'C');
    const {exact,nearest} = index.rank(screen(3,'new',control,entity),null,pool);
    assert.equal(exact.ids[0],'C');
    assert.equal(nearest.ids[0],'D');
  }
});

test('只使用过去其他会话，隔离用户、路径、版本和个性化开关', () => {
  const index = baselineIndex();
  for (const i of [0,0,1,2,3,5]) index.observe(visit(i),raw(),i===0?'E':'C');
  index.observe(visit(1),raw(),'D');
  const delayed = visit(-1);
  delayed.at(-1).available_at = visit(2)[0].event_at;
  index.observe(delayed,raw(),'C');
  for (const r of Object.values(index.rank(visit(2),raw(),pool)))
    assert.deepEqual(r,{matched:1,ids:['E','A','C','D']});
  for (const edit of [
    f => f.forEach(a => a.context.user_ref='other'),
    f => f[1].context.personalization=false,
    f => f[0].context.foreground_app_id='different',
    f => f[2].current_view.app_build='v2'
  ]) {
    const frames = visit(2);
    edit(frames);
    for (const r of Object.values(index.rank(frames,raw(),pool))) assert.deepEqual(r,{ids:pool,matched:0});
  }
});

test('近邻第五名并列全收，未查询目标、未来或模型生成的动作', () => {
  const index = baselineIndex(), frames = visit(9), choice = raw();
  Object.defineProperty(choice,'next_actions',{get(){throw Error('read actions')}});
  Object.defineProperty(choice,'next_tasks',{get(){throw Error('read tasks')}});
  Object.defineProperty(frames[2],'gold',{get(){throw Error('read label')}});
  for (let i=0;i<6;i++) index.observe(visit(i),choice,i%2?'C':'D');
  index.observe(visit(7,'无关地点'),choice,'unseen');
  const {nearest,semantic} = index.rank(frames,choice,pool);
  assert.deepEqual(nearest,{ids:['C','D','A','E'],matched:6});
  assert.deepEqual(index.rankClosest(frames,pool),nearest);
  assert.deepEqual(semantic,{ids:['C','D','A','E'],matched:7});
});

test('会话内先比相似度再投一票，最高分冲突时弃票，原对照不变', () => {
  const index = baselineIndex(), query = visit(4);
  const fallback = {ids:pool,matched:0};
  index.observe(visit(1,'外滩'),null,'C');
  index.observe(visit(1,'外滩'),null,'E');
  assert.deepEqual(index.rankClosest(query,pool),fallback);
  index.observe(visit(1),null,'D');
  index.observe(visit(1),null,'D');
  assert.deepEqual(index.rankClosest(query,pool),{ids:['D','A','C','E'],matched:1});
  assert.deepEqual(index.rank(query,null,pool).nearest,fallback);
  index.observe(visit(1),null,'C');
  assert.deepEqual(index.rankClosest(query,pool),fallback);
});

test('会话内最近邻同样隔离用户、版本、路径、个人授权和未来观测', () => {
  const index = baselineIndex();
  index.observe(visit(1),null,'E');
  for (const edit of [
    f => f.forEach(a => a.context.user_ref='other'),
    f => f[1].context.personalization=false,
    f => f[0].context.foreground_app_id='different',
    f => f[2].current_view.app_build='v2',
    f => f.forEach(a => a.session='s2'),
    f => f.at(-1).available_at=visit(2)[0].event_at
  ]) {
    const frames = visit(1);
    edit(frames);
    const isolated = baselineIndex();
    isolated.observe(frames,null,'E');
    assert.deepEqual(isolated.rankClosest(visit(2),pool),{ids:pool,matched:0});
  }
  assert.deepEqual(index.rankClosest(visit(0),pool),{ids:pool,matched:0});
});
