import test from 'node:test';
import assert from 'node:assert/strict';
import { createPredictionSession, forecast, predict, prepare } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { visibleActivity, visibleEvidence } from '../demo/observation/activity.mjs';
import { checkRecognition } from '../demo/prediction/recognition.mjs';
import { screen, goal, proposal, respond, fail } from './fixtures/state.mjs';

const tap = { type: 'tap' }, change = { type: 'switch_app' };
const aim = '用户可能想分享“合唱排练安排”。';
const stage = '用户正在编辑消息。';
const answer = (evidence, fields) => proposal([evidence.at(-1)], [
  goal('share', evidence, { description: aim, object_type: 'content', ...fields })
], { task: 'chat', stage: 'composing', scene_description: stage });

function handoff(middle = 'chooser') {
  const a = screen(null, { app: 'board', words: '合唱排练安排' });
  const b = screen(a, { app: middle, words: '选择发送工具', action: tap });
  const c = screen(b, { app: 'writer', words: '新消息', action: tap });
  return [a, b, c];
}
function consume(out, last, nowMs = 1) {
  return readAgent2(JSON.parse(JSON.stringify(toAgent2(out))), last,
    { enabled: true, nowMs, deadlineMs: 2, observation_id: out.observation_id });
}

test('原生请求能引证跨应用上屏和中转，来源没有变成任务凭证，Agent2 只读', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const [sys, msg] = JSON.parse(init.body).messages;
    sent.push({ prompt: sys.content, data: JSON.parse(msg.content) });
    return Response.json({ model:'offline', choices:[{message:{content:JSON.stringify(answer([1,2,3]))}}] });
  });
  for (const middle of ['chooser', 'system_overlay']) {
    const frames = handoff(middle), last = frames.at(-1);
    const { output } = await predict(frames);
    const { prompt, data } = sent.at(-1);
    assert.match(prompt, /短暂中断后恢复.*无关切换/);
    assert.match(prompt, /不保证同一任务.*授权/);
    assert.deepEqual(data.local_activity, { start:3, evidence:[3], intent_sources:[1,2] });
    assert.deepEqual(data.trajectory.map(t => [t.event.app_id, t.foreground]),
      [[undefined,'board'], ['board',middle], [middle,'writer']]);
    assert.deepEqual(data.progress.suspended, []);
    const ctx = prepare(frames);
    assert.equal(ctx.sources.size, 0);
    assert.equal(ctx.state.facts.get(2).hit, null);
    assert.equal(output.intent.description, aim);
    assert.deepEqual(output.intent.candidates[0].evidence, [1,2,3]);
    assert.deepEqual(output.next_app.app_ids, forecast(frames).next_app.app_ids);
    const received = consume(output, last);
    assert.ok(Object.isFrozen(received.context));
    assert.equal(received.context.trust, 'untrusted');
    assert.equal(received.context.intent, aim);
    assert.equal(received.context.scene, stage);
    assert.equal(received.intent.candidates[0].support, 'inferred');
    assert.equal(received.next_actions, undefined);
    assert.equal(consume(output,last,2), null);
    assert.equal(consume(output, { ...last, context:{ ...last.context, user_ref:'other' } }), null);
  }
  assert.equal(sent.length, 2);
});

test('无包名也可使用有依据的历史，不生成应用、接收方、操作或恢复能力', async () => {
  const a = screen(null,{app:null,words:'合唱排练安排',action:tap});
  const b = screen(a,{app:'writer',words:'消息',action:change});
  const ctx = prepare([a,b]);
  assert.deepEqual(ctx.state.activity.intent_sources,[1]);
  assert.deepEqual(ctx.state.progress.suspended,[]);
  assert.equal(ctx.state.facts.get(1).event.thread,undefined);
  const good = (await predict([a,b],[],respond(answer([1,2])))).output;
  assert.equal(good.intent.description,aim);
  assert.deepEqual(good.next_app.app_ids,[]);
  for (const fields of [{target:'source'},{support:'supported'},{entity:'old-view-key'}]) {
    const { output } = await predict([a,b],[],respond(answer([1,2],fields)));
    assert.equal(consume(output,b).context.intent,aim);
    assert.equal(output.intent.candidates[0].target,undefined);
    assert.notEqual(output.intent.candidates[0].support,'supported');
  }
  const linked=answer([1,2],{actions:['x']});
  linked.actions=['x'];
  ctx.options=[{key:'x',object_id:null}];
  const {proposal: safe}=checkRecognition(ctx,linked);
  assert.deepEqual(safe.actions,[]);
  assert.deepEqual(safe.intents[0].actions,[]);
});

test('旧编辑不能证明购买或来源会话，本地锚点不能替代旧对象证据', async () => {
  const a = screen(null,{app:'notes',words:'合唱排练安排',action:{type:'edit',region:'排练'}});
  const b = screen(a,{app:'store',words:'商品详情',action:change});
  const ctx=prepare([a,b]);
  assert.deepEqual([...ctx.sources],[1]);
  assert.deepEqual(ctx.state.progress.suspended,[]);
  assert.deepEqual(ctx.state.activity.intent_sources,[1]);
  for (const p of [answer([2]),answer([1,2],{target:'source'}),
    answer([1,2],{action:'purchase',object_type:'product',description:'用户可能想购买商品。'})]) {
    const { output }=await predict([a,b],[],respond(p));
    const received = consume(output,b);
    assert.equal(received.context.intent,p.intents[0].description);
    assert.equal(received.context.trust,'untrusted');
    assert.notEqual(received.intent.candidates[0].support,'supported');
    assert.equal(received.intent.candidates[0].target,undefined);
  }
  assert.ok(!visibleEvidence(ctx,[1]));
  assert.ok(!visibleEvidence(ctx,[1,2],true));
});

test('无动作残屏、缺口、越时、账号、关闭、真实裁剪均收回语义引证', () => {
  const from = screen(null,{app:'press',action:tap});
  const to = (prev,extra={})=>screen(prev,{app:'desk',action:change,...extra});
  const passive=screen(null,{app:'press'});
  const closed=screen(from,{app:'press',action:{type:'cancel'}});
  const broken=screen(from,{app:'press',kind:'shifted'});
  for(const frames of [[passive,to(passive)], [from,to(from,{seq:3})], [from,to(from,{user:'else'})],
    [from,closed,to(closed)], [from,broken,to(broken)]]) {
    assert.deepEqual(prepare(frames).state.activity.intent_sources,[]);
  }
  const b=to(from);
  const ctx=prepare([from,b]);
  assert.deepEqual(ctx.state.activity.intent_sources,[1]);
  ctx.omitted=new Set([1]);
  assert.deepEqual(visibleActivity(ctx.state.activity,ctx.state.trajectory,ctx.omitted).intent_sources,[]);
  assert.ok(!visibleEvidence(ctx,[1,2]));
  from.ui.clock=b.ui.clock='device';
  b.event_at=b.available_at='2026-01-01T00:06:00.000Z';
  assert.deepEqual(prepare([from,b]).state.activity.intent_sources,[]);
  assert.throws(()=>prepare([from,to(from,{session:'another'})]));
});

test('改换目标与中断后恢复由新的完整提案区分，过期上下文不能随失败复用', async () => {
  const state=createPredictionSession();
  const a=screen(null,{app:'desk',words:'排练日程',action:tap});
  const b=screen(a,{app:'reader',words:'天气预报',action:change});
  const c=screen(b,{app:'calendar',words:'排练日程',action:tap});
  const run=async(frames,text,refs)=>{
    const {output}=await predict(frames,[],respond(answer(refs,{description:text})),{sessionState:state});
    assert.equal(output.intent.candidates.length,1);
    assert.equal(consume(output,frames.at(-1)).context.intent,text);
  };
  await run([a],'用户可能想分享排练计划。',[1]);
  await run([a,b],'用户可能想分享天气预报。',[2]);
  await run([a,b,c],'用户可能想把排练安排分享出去。',[1,3]);
  const d=screen(c,{app:'calendar',words:'排练日程'});
  for(const frame of [a,b,c,d]) frame.ui.clock='device';
  d.event_at=d.available_at='2026-01-01T00:06:00.000Z';
  await run([a,b,c],'用户可能想把排练安排分享出去。',[1,3]);
  const {output}=await predict([a,b,c,d],[],fail,{sessionState:state});
  assert.equal(consume(output,d).context.intent,null);
});

test('连续记录的空树手势只作短暂过渡，不能引证空页或跨过缺失观测', () => {
  const initial = screen(null, { app:null, words:'活动安排' });
  const frames = [initial];
  for (let count=1; count<=3; count++) {
    const next=screen(frames.at(-1), {app:null,action:tap});
    next.ui.nodes=[];
    frames.push(next);
    const last=screen(next, {app:null,words:'编辑活动'});
    const ctx=prepare([...frames,last]);
    assert.deepEqual(ctx.state.activity.intent_sources, count<3 ? [1] : []);
    assert.ok(!visibleEvidence(ctx,[next.seq,last.seq]));
  }
});

test('旧活动仅开放两个最近区间，单纯启动切换不能把残屏当作来源', () => {
  const frames=[];
  for (const app of ['first','second','third','now'])
    frames.push(screen(frames.at(-1),{app,action:tap}));
  assert.deepEqual(prepare(frames).state.activity.intent_sources,[2,3]);
  const first=screen(null,{app:'old'});
  const boot=screen(first,{app:'new',action:change});
  assert.deepEqual(prepare([first,boot]).state.activity.intent_sources,[]);
});
