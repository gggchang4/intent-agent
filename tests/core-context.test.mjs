import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createPredictionSession, predict, prepare, coreText, forecast } from '../demo/engine.mjs';
import { visibleEvidence } from '../demo/observation/activity.mjs';
import { fitUserMessage } from '../demo/context/budget.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { createAgent1Server } from '../demo/server.mjs';
import { screen, goal, proposal, fail } from './fixtures/state.mjs';

const tap = { type:'tap' };
const site = '用户可能想为观星挑选合适的场地。';
const backup = '用户可能想制定雨天的室内备选方案。';
const scene = '用户正在查看观测场地。';
const first = () => screen(null,{ app:'one', action:tap, words:'观星 场地 海拔 视野' });
const aim = (evidence, description) => goal('other', evidence, { object_type:'other', description });
const reply = (n, intents, description=scene) => proposal([n], intents, {
  task:'other', stage:'other', scene_description:description
});
async function step(frames, sessionState, answer) {
  const sent = [];
  const {output, error} = await predict(frames, [], async payload => {
    sent.push(payload);
    return { model:'fixture', proposal:structuredClone(answer) };
  }, { sessionState });
  assert.equal(error, null);
  assert.equal(sent.length,1);
  assert.deepEqual(output.next_app, forecast(frames).next_app);
  const received = readAgent2(JSON.parse(JSON.stringify(toAgent2(output))), frames.at(-1),
    { enabled:true, nowMs:0, deadlineMs:1, observation_id:output.observation_id });
  assert.equal(received.context.trust, 'untrusted');
  assert.equal(received.context.intent, coreText(output).intent);
  assert.ok(Object.isFrozen(received.context));
  assert.equal(received.next_actions, undefined);
  return { output, text:coreText(output), sent:sent[0], received };
}

test('a hypothesis can explain a handoff but has no authority or independent evidentiary value', async () => {
  const h = createPredictionSession(), a = first();
  const b = screen(a,{ app:'two', action:tap, words:'郊外视野 和 光污染分布' });
  assert.equal((await step([a], h, reply(1,[aim([1],site)]))).sent.previous_goal, undefined);
  const next = await step([a,b], h, reply(2,[aim([1,2],site)], '用户正在查看光污染分布。'));
  assert.deepEqual(next.sent.previous_goal,{trust:'untrusted', through_seq:1, description:site, evidence:[1]});
  assert.ok(!JSON.stringify(next.sent.trajectory).includes(site));
  assert.deepEqual(next.sent.local_activity.intent_sources,[1]);
  assert.deepEqual(next.sent.progress.suspended,[]);
  assert.deepEqual(next.text, {scene:'用户正在查看光污染分布。', intent:site, next_app:next.output.next_app.description});
  assert.equal(next.received.intent.candidates[0].support,'inferred');
  assert.equal((await step([a,b], undefined, reply(2,[]))).sent.previous_goal, undefined);
  const c = screen(b,{app:'three', action:tap, words:'展馆 雨天 室内备选方案'});
  const changed = await step([a,b,c], h, reply(3,[aim([3],backup)],'用户正在查看室内展馆。'));
  assert.equal(changed.sent.previous_goal.description,site);
  assert.equal(changed.text.intent,backup);
  assert.ok(!JSON.stringify(changed.received).includes(site));
  const d = screen(c,{app:'one', action:tap, words:'观星 场地 视野'});
  const restored = await step([a,b,c,d],h,reply(4,[aim([4],site)]));
  assert.equal(restored.sent.previous_goal.description,backup);
  assert.equal(restored.text.intent,site);
  assert.deepEqual(restored.output.intent.candidates[0].evidence,[4]);
});

test('alternate paths and paraphrases replace rather than accumulate judgments or citations', async () => {
  for (const type of ['swipe','tap']) {
    const h=createPredictionSession(), a=first();
    const b=screen(a,{app:'one',action:{type},words:'观星场地推荐'});
    const c=screen(b,{app:'one',action:tap,words:'场地对比 视野'});
    await step([a],h,reply(1,[aim([1],site)]));
    const same=await step([a,b],h,reply(2,[aim([2],site)]));
    assert.deepEqual(same.output.intent.candidates[0].evidence,[2]);
    const revised='用户可能在寻找适合观星的地方。';
    const last=await step([a,b,c],h,reply(3,[aim([2,3],revised)]));
    assert.deepEqual(last.sent.previous_goal.evidence,[2]);
    assert.equal(last.text.intent,revised);
    assert.equal(last.output.intent.candidates.length,1);
  }
});

test('a tie, rejection, withdrawal, a change in history permissions, account or observation change cannot seed a new hint', async () => {
  for (const reason of ['tie','unobserved','cancel','cancelAcross','account','revise','private','gap','changedInput','reset','repeat']) {
    const h=createPredictionSession(), a=first();
    const goals = reason==='tie' ? [aim([1],site),aim([1],backup)] : [aim([reason==='unobserved'?10:1],site)];
    await step([a],h,reply(1,goals));
    if (reason==='reset') h.reset();
    if (reason==='revise') a.ui.nodes.at(-1)[5]='菜单';
    if (reason==='account') a.context.user_ref='next';
    const withdrawn=reason.startsWith('cancel');
    const b = screen(a,{app:reason==='cancelAcross'?'two':'one', words:'展馆 雨天 室内备选方案',
      user:a.context.user_ref, seq:reason==='gap'?3:2, action:withdrawn?{type:'cancel'}:
        reason==='changedInput'?{type:'edit',region:'室内备选方案'}:tap});
    if (reason==='private') b.context.personalization=false;
    const frames = reason==='repeat' ? [a] : [a,b];
    const res=await step(frames,h,reply(frames.at(-1).seq,[]));
    assert.equal(res.sent.previous_goal,undefined,reason);
    if (reason==='cancelAcross') assert.deepEqual(res.sent.local_activity.intent_sources,[]);
  }
});

test('a valid repeated purpose plus a rejected alternative cannot silently promote the old pointer', async () => {
  const h=createPredictionSession(), a=first();
  const b=screen(a,{app:'one',action:tap,words:'观星视野'});
  const c=screen(b,{app:'one',action:tap,words:'附近活动'});
  await step([a],h,reply(1,[aim([1],site)]));
  const partial=await step([a,b],h,reply(2,[aim([2],site),aim([7],backup)]));
  assert.equal(partial.text.intent,[site,backup].join('\n'));
  assert.equal(partial.received.context.intent,partial.text.intent);
  assert.deepEqual(partial.output.intent.candidates[1].evidence,[]);
  assert.ok(partial.output.invalid_fields.includes('intent'));
  const again=await step([a,b,c],h,reply(3,[aim([3],backup)]));
  assert.equal(again.sent.previous_goal,undefined);
  assert.equal(again.received.context.intent,backup);
});

test('a closed personalization setting never reads external history or breaks same-prefix reasoning',async () => {
  const h=createPredictionSession(), a=first(), b=screen(a,{app:'two',action:tap,words:'视野'});
  for (const frame of [a,b]) frame.context.personalization=false;
  a.context.previous_completed_sessions=[['private-history']];
  b.context.previous_completed_sessions=[['other-private-history']];
  await step([a],h,reply(1,[aim([1],site)]));
  const result=await step([a,b],h,reply(2,[aim([1,2],site)]));
  assert.equal(result.sent.previous_goal.description,site);
  assert.doesNotMatch(JSON.stringify(result.sent),/private-history/);
  assert.equal((await step([a,b],undefined,reply(2,[]))).sent.previous_goal,undefined);
});

test('changing an unbound view with a failed reading does not silently publish the last guess',async () => {
  const sessionState=createPredictionSession(), a=first(), b=screen(a,{app:'one',action:tap,words:'其他活动'});
  await step([a],sessionState,reply(1,[aim([1],site)]));
  const {output}=await predict([a,b],[],fail,{sessionState});
  assert.equal(coreText(output).intent,null);
  assert.equal(toAgent2(output).context.intent,null);
  const fixed=await step([a,b],sessionState,reply(2,[aim([2],backup)]));
  assert.equal(fixed.sent.previous_goal,undefined);
  assert.equal(fixed.text.intent,backup);
});

test('a contiguous blank wait is a bridge only, never evidence or a repair for an invalid proposal',async () => {
  const a=first(), b=screen(a,{app:'one',action:{type:'wait'}});
  b.ui.nodes=[];
  const c=screen(b,{app:'two',action:tap,words:'野外场地详情'});
  const ctx=prepare([a,b,c]);
  assert.deepEqual(ctx.state.activity.intent_sources,[1]);
  assert.ok(visibleEvidence(ctx,[1,3]));
  for(const refs of [[1],[2,3],[1,2,3],[99,3],new Array(1)]) assert.ok(!visibleEvidence(ctx,refs));
  assert.equal(prepare([a,b]).state.activity,null);
  const out=await step([a,b,c],undefined,reply(3,[aim([1,2,3],site)]));
  assert.equal(out.text.intent,site);
  assert.deepEqual(out.output.intent.candidates[0].evidence,[]);
  assert.ok(out.output.invalid_fields.includes('intent'));
  const unknown=screen(a,{app:'one',kind:'shifted',action:{type:'wait'}});
  const d=screen(unknown,{app:'two',action:tap});
  assert.deepEqual(prepare([a,unknown,d]).state.activity.intent_sources,[]);
  const old=first(), current=screen(old,{app:'one',action:tap});
  old.ui.clock=current.ui.clock='device';
  current.event_at=current.available_at='2026-01-01T00:06:00Z';
  assert.deepEqual(prepare([old,current]).state.activity.evidence,[2]);
});

test('wire budget discards the optional hypothesis before sacrificing any real observation',()=>{
  const input={trajectory:[{event:{seq:1},after:{texts:['早前活动']}},{event:{seq:2},after:{}}]};
  const bytes=Buffer.byteLength(JSON.stringify(input));
  const copy=structuredClone(input);
  input.previous_goal={trust:'untrusted',evidence:[1],description:site};
  assert.equal(fitUserMessage(input,bytes),true);
  assert.deepEqual(input,copy);
});

test('core HTTP and streaming views agree with the full checked packet and keep Agent2 independent',async t=>{
  const post=globalThis.fetch, server=createAgent1Server();
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  t.mock.property(process,'env',{...process.env,DEEPSEEK_API_KEY:'offline',DEEPSEEK_API_URL:''});
  t.mock.method(globalThis,'fetch',async ()=>Response.json({model:'fixture',choices:[
    {message:{content:JSON.stringify(reply(1,[aim([1],site)]))}}]}));
  const run=url=>post(origin+'/api/'+url,{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({frames:[first()]})});
  const {output}=await (await run('predict')).json();
  assert.equal(output.schema_version,3);
  const projected=coreText(output);
  assert.deepEqual(await (await run('predict?view=core')).json(),{output:projected});
  const [early,final]=(await (await run('predict?view=core&include=agent2&stream=1')).text())
    .trim().split('\n').map(r=>JSON.parse(r));
  assert.deepEqual(early.output,await (await run('forecast?view=core')).json());
  assert.equal(early.output.intent,null);
  assert.deepEqual(final.output,projected);
  assert.equal(final.agent2.context.intent,site);
  assert.equal(final.agent2.context.scene,scene);
});
