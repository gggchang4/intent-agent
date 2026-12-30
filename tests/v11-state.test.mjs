import { present } from '../demo/delivery/output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../demo/runtime/finalize.mjs';
import { bindRequestEvidence } from '../demo/prediction/requests.mjs';
import { createPredictionSession } from '../demo/session/session.mjs';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { screen, goal, proposal, respond, fail } from './fixtures/state.mjs';

// These tests inspect control bindings. A displayed sentence is never a binding.
import { primaryIntent as primary } from '../demo/prediction/intents.mjs';
const gate = { enabled: true, nowMs: 1, deadlineMs: 2 };
const run = async (sessionState, frames, p, options = {}) =>
  (await predict(frames, [], respond(p), { sessionState, ...options })).output;

const unavailable = async (sessionState, frames) => {
  const result = await predict(frames, [], fail, { sessionState });
  assert.equal(result.error, 'unavailable');
  return result.output;
};

test('unidentified UI supports a local scene and a weak purpose without a task, package or receipt', async () => {
  const a = screen(null, { app: null, words: 'Card 12.80' });
  const b = screen(a, { app: null, words: 'Other card', action: { type: 'tap' } });
  const ctx = prepare([a,b]), fact = ctx.state.facts.get(2), entry = ctx.payload.trajectory.at(-1);
  assert.equal(fact.event, entry.event);
  assert.equal(fact.observation, entry);
  assert.equal(ctx.events[1], entry.event);
  assert.equal(ctx.payload.current_view.items[1].parent, 4);
  assert.equal(ctx.payload.current_view.items[1].ancestor, 3);
  assert.equal(ctx.state.active, null);
  assert.equal(ctx.state.progress.active, null);
  assert.equal(ctx.sources.size, 0);
  assert.equal(ctx.foreground, null);
  const p = proposal([1,2], [goal('browse', [1,2], { support: 'supported' })]);
  for (const out of [assemble(ctx, p), await run(createPredictionSession(), [a,b], p)]) {
    assert.deepEqual(out.current_task.evidence, [1,2]);
    assert.equal(out.current_task.app_id, null);
    assert.equal(out.current_task.object, null);
    assert.equal(present(out).scene.status, 'insufficient');
    assert.equal(primary(out).support, 'inferred');
    assert.equal(present(out).next_app.status, 'unknown_foreground');
    assert.deepEqual(out.next_actions, []);
    assert.equal(entry.event.association.target.label, 'Card 12.80');
    assert.equal(entry.event.after_link.reason, 'label_not_repeated');
    assert.equal(entry.before, 1);
    const envelope = toAgent2(present(out));
    assert.equal(envelope.semantic.scene.status, 'insufficient');
    assert.equal(readAgent2(envelope, b, gate).scene.stage, 'details');
    assert.equal(present(out).next_actions, undefined);
    assert.doesNotMatch(JSON.stringify(envelope), /Card 12|Other card|12.80/);
  }
});

test('gap, closure or app change cannot join local observations or bind a predecessor', async () => {
  const a = screen(null,{app:null}), b = screen(a,{app:null,kind:'shifted',action:{type:'tap'}});
  const c = screen(b,{app:null,action:{type:'tap'}});
  const partial = await run(null, [a,b], proposal([1,2],[goal('browse',[2])]));
  assert.equal(partial.current_task, null);
  const gap = prepare([a,b]);
  assert.equal(gap.state.activity, null);
  assert.equal(gap.events[1].association.status,'candidate');
  assert.equal(gap.events[1].after_link.reason,'unusable_after');
  for (const frames of [[a,b,c],[a,screen(a,{app:'other'})],[a,screen(a,{app:null,seq:3})]]) {
    const out = await run(null, frames, proposal([1,frames.at(-1).seq],[goal('browse',[1])]));
    assert.equal(present(out).scene.task_type, null);
    assert.deepEqual(present(out).intent.candidates, []);
    assert.deepEqual(prepare(frames).state.activity.evidence,[frames.at(-1).seq]);
  }
  const d = screen(c,{app:null, action:{type:'cancel'}});
  const h = createPredictionSession();
  await run(h,[a,b,c],proposal([3],[goal('browse',[3])]));
  const ended = await run(h,[a,b,c,d],proposal([3,4],[goal('browse',[3])]));
  assert.equal(primary(ended),null);
  assert.equal(h.inspect().hypotheses[0].status,'withdrawn');
});

test('independent projections survive invalid steps, invalid goals, stage-only replies and tied categories', async () => {
  const a = screen(), frames = [a];
  const out = await run(null,frames,proposal([1],[goal('browse',[1],{actions:['bad']}),
    goal('save',[1])],{actions:['bad']}));
  assert.equal(present(out).scene.status,'insufficient');
  assert.equal(present(out).intent.status,'insufficient');
  assert.equal(primary(out),null);
  assert.deepEqual(present(out).intent.candidates.map(r=>r.action),['browse','save']);
  assert.equal(present(out).intent.primary_rank,null);
  assert.deepEqual(out.invalid_fields,['actions']);
  assert.deepEqual(out.next_actions,[]);
  const same = await run(null,frames,proposal([1],[
    goal('share',[1],{target:'group'}),goal('share',[1],{target:'contact'})]));
  assert.equal(same.user_intents.length,2);
  assert.equal(present(same).intent.candidates.length,2);
  assert.equal(present(same).intent.primary_rank,null);
  assert.equal(primary(same), null);
  assert.ok(present(same).intent.candidates.every(c => c.action === 'share'));
  const bad = await run(null,frames,{task:'product_browse',stage:'details',evidence:[1],intents:'oops'});
  assert.equal(present(bad).scene.status,'insufficient');
  assert.equal(present(bad).intent.description,'oops');
  assert.deepEqual(bad.invalid_fields,['intent']);
  assert.deepEqual(bad.user_intents,[]);
  const stage = await run(null,frames,proposal([1],[],{task:null}));
  assert.equal(present(stage).scene.status,'insufficient');
  assert.equal(present(stage).scene.stage,'details');
  assert.deepEqual(present(stage).scene.evidence,[1]);
  const invalid = await run(null,frames,proposal([2],[goal('browse',[1]),goal('save',[2])]));
  assert.equal(present(invalid).scene.status,'insufficient');
  assert.equal(primary(invalid).action,'browse');
  assert.deepEqual(invalid.invalid_fields,['scene','intent']);
});

test('a refresh, repeat inference and reordered guesses cannot manufacture support or new votes', async () => {
  const a = screen(), b = screen(a), c = screen(b,{action:{type:'tap'}});
  const h = createPredictionSession();
  const first = await run(h,[a],proposal([1],[goal('browse',[1]),goal('share',[1])]));
  first.user_intents[0].evidence.push(100);
  h.inspect().hypotheses[0].evidence.push(101);
  const second = await run(h,[a,b],proposal([2],[goal('share',[1,2],{support:'supported'}),
    goal('browse',[2]),goal('compare',[2])]));
  assert.equal(prepare([a,b]).events[1].repeat_of,1);
  assert.deepEqual(second.user_intents.map(x=>[x.action,x.evidence,x.support,x.rank]),[
    ['browse',[1],'inferred',1],['share',[1],'inferred',2]]);
  const repeat = await run(h,[a,b],proposal([2],[]));
  assert.equal(primary(repeat),null);
  assert.equal(h.inspect().hypotheses.length,2);
  assert.equal(repeat.user_intents[0].action,'browse');
  const next = await run(h,[a,b,c],proposal([3],[goal('share',[3])]));
  assert.equal(next.user_intents[0].action,'share');
  assert.deepEqual(next.user_intents[0].evidence,[1,3]);
  assert.equal(primary(next).action,'share');
  assert.equal(next.user_intents.length,1);
  const step = prepare([a,b,c]).state.trajectory.at(-1);
  assert.equal(step.delta.app_tree_bytes,'same');
  assert.equal(step.delta.image_bytes,'changed');
  assert.equal(step.event.association.status,'candidate');
  assert.equal(step.event.operation,undefined);
  assert.equal((await run(null,[a,b,c],proposal([3]))).user_intents.length,0);
});

test('input changes suspend old explanations until independently re-supported, conflicts do not disappear', async () => {
  const a = screen(null,{app:null,action:{type:'edit',region:'cone'}});
  const b = screen(a,{app:null,action:{type:'edit',region:'coffee'}});
  const c = screen(b,{app:null,action:{type:'tap'}});
  const h = createPredictionSession();
  await run(h,[a],proposal([1],[goal('save',[1]),goal('browse',[1])]));
  const second = await run(h,[a,b],proposal([2],[goal('browse',[1,2])]));
  assert.deepEqual(prepare([a,b]).events.map(e=>e.input),['cone','coffee']);
  assert.deepEqual(second.user_intents[0].evidence,[1,2]);
  assert.equal(h.inspect().hypotheses[0].reason,'input_changed');
  const third = await run(h,[a,b,c],proposal([3],[goal('save',[1],{conflicts:[3]})]));
  assert.deepEqual(third.user_intents.map(i=>i.action),['browse']);
  const entry = h.inspect().hypotheses[0];
  assert.equal(entry.status,'conflict');
  assert.deepEqual(entry.conflicts,[3]);
  const repeated = await run(h,[a,b,c],proposal([3],[goal('save',[3])]));
  assert.equal(primary(repeated).action,'browse');
  assert.equal(h.inspect().hypotheses[0].status,'conflict');
});

test('only foreground visits determine the app list, including on failure or an attempted semantic override', async () => {
  const a = screen(null,{app:'zara'}), b = screen(a,{app:'system_overlay',kind:'no_window',
    action:{type:'switch_app',region:'RapidBox'}}), c = screen(b,{app:'rapidbox'}), h = createPredictionSession();
  const first = await run(h,[a],proposal([1],[goal('browse',[1])]));
  assert.equal(present(first).next_app.status,'no_candidates');
  const second = await run(h,[a,b],proposal([2]));
  assert.equal(prepare([a,b]).events[1].requested_app,'RapidBox');
  assert.equal(second.foreground_forecast,null);
  assert.equal(h.inspect().hypotheses[0].status,'paused');
  const opts = {sessionState:h, installedApps:['zara','rapidbox','x','y','z'], semanticFusion:'llm_final'};
  const baseline = forecast([a,b,c],opts);
  const result = await predict([a,b,c],[],async input=>{
    assert.equal(input.app_choices,undefined);
    return {model:'fixture',proposal:proposal([3],[],{destination:{order:['z','x','y']}})};
  },opts);
  assert.deepEqual(result.output.foreground_forecast,baseline.foreground_forecast);
  const { app_ids } = present(result.output).next_app;
  assert.equal(app_ids.length,3);
  assert.ok(!app_ids.includes('rapidbox'));
  assert.deepEqual(result.output.user_intents,[]);
  const failed = await predict([a,b,c],[],fail,opts);
  assert.equal(failed.error,'unavailable');
  assert.deepEqual(present(failed.output).next_app,present(baseline).next_app);
  assert.equal(failed.output.next_actions.length,0);
  assert.equal(failed.output.current_task.task_type,'product_browse');
});

test('same-name objects keep separate hypotheses after reordering, object IDs cannot migrate to a different item', async () => {
  const x = { name:'Similar', type:'product', object_ref:'left' };
  const y = { ...x, object_ref:'right' };
  const a = screen(null,{entities:{x,y}}), b = screen(a,{entities:{y,x},action:{type:'tap'}});
  const h = createPredictionSession();
  await run(h,[a],proposal([1],[goal('browse',[1],{entity:'x'}),goal('save',[1],{entity:'y'})]));
  const out = await unavailable(h,[a,b]);
  assert.deepEqual(out.user_intents.map(r=>[r.action,r.object_id]),[['browse','obj_2'],['save','obj_1']]);
  const c = screen(b,{entities:{y,x:{...x,object_ref:'different'}},action:{type:'tap'}});
  const other = await unavailable(h,[a,b,c]);
  assert.deepEqual(other.user_intents.map(r=>r.action),['save']);
  assert.equal(h.inspect().hypotheses[0].reason,'object_unconfirmed');
  assert.doesNotMatch(JSON.stringify(h.inspect()),/Similar|left|right|different/);
});

test('a scoped withdrawal is applied even on provider failure, survives omission, and cannot authorize a step', async () => {
  const x = { type:'product', name:'Cone', object_ref:'x' }, entities = { x };
  const a = screen(null,{entities,action:{type:'instruction',object_ref:'x',region:'Purchase this'}});
  const b = screen(a,{entities,
    action:{type:'instruction',object_ref:'x',region:'Do not purchase this'}});
  const packet = proposal([1],[goal('purchase',[1],{entity:'x',support:'supported'}),goal('browse',[1],{entity:'x'})]);
  const h = createPredictionSession();
  const directives = [{seq:2,quote:'Do not purchase',entity:'x',action:'purchase',object_type:'product',state:'withdraw'}];
  const requestEvidence = bindRequestEvidence(prepare([a]),[{...directives[0],seq:1,quote:'Purchase this',state:'affirm'}]);
  const first = await run(h,[a],packet,{requestEvidence});
  assert.equal(primary(first).action,'purchase');
  assert.equal(primary(first).support,'supported');
  const bound = bindRequestEvidence(prepare([a,b]),directives);
  const result = await predict([a,b],[],fail,{sessionState:h,requestEvidence:bound});
  assert.equal(result.interpretation.status,'provided');
  assert.equal(result.error,'unavailable');
  assert.equal(result.output.user_intents.some(r=>r.action==='purchase'),false);
  assert.equal(h.inspect().hypotheses[0].status,'withdrawn');
  assert.deepEqual(h.inspect().hypotheses[0].conflicts,[2]);
  const c = screen(b,{entities,words:'确认订单 · Cone',action:{type:'tap'},targets:{
    k:{actions:['tap'],operation:'purchase',label:'Buy',entity_ref:'x'}
  }});
  const contrary = await run(h,[a,b,c],proposal([3],[goal('purchase',[3],{entity:'x',actions:['k']})],
    {task:'product_purchase',stage:'checkout',actions:['k']}));
  assert.equal(contrary.user_intents.some(r=>r.action==='purchase'),false);
  assert.deepEqual(contrary.next_actions,[]);
  assert.equal(present(contrary).intent.candidates.some(r => r.action === 'purchase'), false);
  assert.equal(toAgent2(present(contrary)).semantic.next_actions, undefined);
  const d = screen(c,{entities,action:{type:'instruction',object_ref:'x',region:'Purchase this now'}});
  const yes = bindRequestEvidence(prepare([a,b,c,d]),[...directives,{...directives[0],seq:4,
    quote:'Purchase this',state:'affirm'}]);
  const resumed = await run(h,[a,b,c,d],proposal([4],[goal('purchase',[4],{entity:'x',support:'supported'})]),
    {requestEvidence:yes});
  assert.equal(resumed.user_intents[0].support,'supported');
  assert.equal(h.inspect().hypotheses[0].status,'active');
});

test('return requires a stable task anchor and completed work does not revive', async () => {
  for (const tag of ['confirmed-task',null]) {
    const a = screen(null,{tag}), b = screen(a,{app:'chat',action:{type:'switch_app',region:'Chat'}});
    const c = screen(b,{tag,action:{type:'switch_app',region:'Shop'}});
    const d = screen(c,{tag,action:{type:'task_completed'}});
    const e = screen(d,{tag});
    const h = createPredictionSession();
    await run(h,[a],proposal([1],[goal('browse',[1])]));
    await run(h,[a,b],proposal([2]));
    assert.equal(h.inspect().hypotheses[0].status,'paused');
    const back = await unavailable(h,[a,b,c]);
    assert.equal(back.user_intents.length,tag ? 1 : 0);
    const end = await run(h,[a,b,c,d],proposal([4]));
    assert.equal(primary(end),null);
    if (tag) assert.equal(h.inspect().hypotheses[0].status,'completed');
    const refresh = await run(h,[a,b,c,d,e],proposal([5],[goal('browse',[1])]));
    assert.equal(refresh.user_intents.length,0);
  }
});

test('revisions earlier than the head expire cached judgments and reject obsolete packets and suffixes', async () => {
  const a = screen(), b = screen(a,{action:{type:'tap'}});
  const h = createPredictionSession();
  const out = await run(h,[a,b],proposal([2],[goal('browse',[2])]));
  const fixed = structuredClone(a);
  fixed.ui.revision = fixed.revision = 2;
  fixed.ui.nodes[2][5] = 'Revised';
  const changed = await run(h,[fixed,b],proposal([2]));
  assert.notEqual(out.observation_id,changed.observation_id);
  assert.equal(changed.user_intents.length,0);
  assert.equal(h.inspect().changes[0].status,'expired');
  assert.equal(readAgent2(toAgent2(present(out)),b,{...gate,observation_id:changed.observation_id}),null);
  assert.equal((await predict([fixed,b],[],async()=>({output:out}))).error,'malformed');
  const prior = structuredClone(h.inspect());
  const late = await predict([a,b],[],async()=>assert.fail('must not run stale requests'),{sessionState:h});
  assert.equal(late.error,'stale');
  assert.equal(readAgent2(toAgent2(present(late.output)),b,gate),null);
  assert.deepEqual(h.inspect(),prior);
  const short = await run(h,[fixed],proposal([1]));
  assert.equal(short.superseded,true);
  assert.deepEqual(h.inspect(),prior);
});

test('late predictions cannot mutate the current scope, including same-head repairs, reset and logout', async () => {
  for (const mode of ['next','repair','reset','logout','session','forecast']) {
    const a = screen(), b = screen(a,{action:{type:'tap'}});
    const h = createPredictionSession(), pending = Promise.withResolvers();
    const late = predict([a,b],[],()=>pending.promise,{sessionState:h});
    const c = screen(b,{user:mode==='logout' ? 'second' : 'owner'});
    if (mode==='reset') h.reset();
    else if (mode==='forecast') forecast([a,b,c],{sessionState:h});
    else if (mode==='repair') {
      const fixed = structuredClone(a);
      fixed.ui.revision = fixed.revision = 2;
      await run(h,[fixed,b],proposal([2],[goal('compare',[2])]));
    } else if (mode==='session') await run(h,[screen(null,{session:'new'})],proposal([1]));
    else await run(h,[a,b,c],proposal([3],[goal('save',[3])]));
    const current = h.inspect();
    pending.resolve({model:'fixture',proposal:proposal([2],[goal('browse',[2])])});
    const result = await late;
    assert.equal(result.error,'stale',mode);
    assert.equal(result.output.superseded,true);
    assert.equal(primary(result.output),null);
    assert.equal(readAgent2(toAgent2(present(result.output)),b,gate),null);
    assert.deepEqual(h.inspect(),current);
  }
});

test('failed calls retain eligible goals only, never old actions, and a stale scene is not carried to a new page', async () => {
  const a = screen(null,{targets:{k:{actions:['tap'],label:'Buy'}}});
  const b = screen(a,{targets:a.current_view.targets}), c = screen(b,{words:'Different page'});
  const h = createPredictionSession();
  const ok = await run(h,[a],proposal([1],[goal('browse',[1],{actions:['k']})],{actions:['k']}));
  assert.equal(ok.next_actions.length,1);
  const failure = await predict([a,b],[],fail,{sessionState:h});
  assert.equal(failure.error,'unavailable');
  assert.equal(present(failure.output).scene.status,'insufficient');
  assert.equal(primary(failure.output).action,'browse');
  assert.equal(present(failure.output).next_actions, undefined);
  assert.deepEqual(failure.output.next_actions,[]);
  const result = await predict([a,b,c],[],async()=>new Promise(()=>{}),{sessionState:h,timeoutMs:20});
  assert.equal(result.error,'timeout');
  assert.equal(present(result.output, {error:result.error}).scene.status,'failed');
  assert.equal(primary(result.output).action,'browse');
  assert.equal(result.output.current_task,undefined);
});

test('two searches in the same category stay separate unless the new reading relates the actual evidence', async () => {
  const a = screen(null,{action:{type:'edit',region:'womens shoes'}});
  const b = screen(a,{action:{type:'edit',region:'mens shoes'}});
  const h = createPredictionSession();
  await run(h,[a],proposal([1],[goal('browse',[1])]));
  const out = await run(h,[a,b],proposal([2],[goal('browse',[2])]));
  assert.deepEqual(out.user_intents.map(r=>r.evidence),[[2]]);
  assert.deepEqual(h.inspect().hypotheses.map(r=>[r.status,r.evidence]),[['paused',[1]],['active',[2]]]);
});

test('support selects the primary only among current candidates, never across independent turns', async () => {
  const entities = {x:{object_ref:'stable',type:'product',name:'A'}};
  const a = screen(null,{entities,action:{type:'instruction',object_ref:'stable',region:'Purchase A'}});
  const b = screen(a,{entities,action:{type:'tap'}});
  const h = createPredictionSession();
  const directive = {seq:1,quote:'Purchase A',state:'affirm',action:'purchase',object_type:'product',entity:'x'};
  const requestEvidence = bindRequestEvidence(prepare([a]),[directive]);
  const out = await run(h,[a],proposal([1],[goal('browse',[1],{entity:'x'}),
    goal('purchase',[1],{entity:'x',support:'supported'})]),{requestEvidence});
  assert.equal(out.user_intents[0].action,'browse');
  assert.equal(out.user_intents[1].support,'supported');
  assert.equal(primary(out).action,'purchase');
  assert.equal(present(out).intent.primary_rank,2);
  const updated = await run(h,[a,b],proposal([2],['save','share','compare'].map(s=>goal(s,[2]))),
    {requestEvidence:bindRequestEvidence(prepare([a,b]),[directive])});
  assert.equal(updated.user_intents.length,3);
  assert.equal(primary(updated), null);
  assert.deepEqual(updated.user_intents.map(g => g.action), ['save','share','compare']);
  assert.equal(h.inspect().hypotheses.length,3);
  const failed = await unavailable(h, [a,b]);
  assert.deepEqual(failed.user_intents.map(g => g.action), ['save','share','compare']);
});

test('native HTTP sessions isolate one checked hypothesis from evidence and never echo it to Agent2', async t => {
  const { createAgent1Server } = await import('../demo/server.mjs');
  const { once } = await import('node:events');
  const post = globalThis.fetch;
  const server = createAgent1Server();
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const a = screen(), b = screen(a,{action:{type:'tap'}});
  t.mock.property(process,'env',{...process.env,DEEPSEEK_API_KEY:'offline',DEEPSEEK_API_URL:''});
  let calls = 0;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    calls++;
    const messages = JSON.parse(init.body).messages;
    const request = JSON.parse(messages[1].content);
    assert.doesNotMatch(init.body,/secret-interpretation|secret-review|secret-goal|bad-client-state/);
    assert.deepEqual(request.previous_goal, calls === 1 ? undefined : {
      trust:'untrusted', through_seq:1, evidence:[1], description:'用户可能想分享一份周报。'
    });
    assert.doesNotMatch(JSON.stringify(request.trajectory),/用户可能想分享一份周报/);
    assert.equal(request.trajectory.length,calls);
    assert.equal(request.local_activity.start,1);
    const p = calls === 1 ? proposal([1],[goal('share',[1],{why:'secret-interpretation',
      description:'用户可能想分享一份周报。'})]) : proposal([2]);
    return Response.json({model:'fixture',choices:[{message:{content:JSON.stringify(p)}}]});
  });
  for (const frames of [[a],[a,b]]) {
    const response = await post(origin+'/api/predict?stream=1&include=agent2',{
      method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({frames,goal:'secret-goal',manual:'secret-review',sessionState:'bad-client-state'})
    });
    assert.equal(response.status,200);
    const [early,final] = (await response.text()).trim().split('\n').map(x=>JSON.parse(x));
    assert.equal(early.output.intent.status,'pending');
    if (frames.length === 1) {
      assert.equal(final.output.intent.candidates[0].action,'share');
      assert.deepEqual(final.output.intent.candidates[0].evidence,[1]);
      assert.equal(final.agent2.semantic.intent.candidates[0].support,'inferred');
      assert.equal(final.agent2.context.intent,'用户可能想分享一份周报。');
    } else {
      assert.equal(final.output.intent.status,'insufficient');
      assert.deepEqual(final.agent2.semantic.intent.candidates,[]);
      assert.equal(final.agent2.context.intent,null);
    }
    assert.doesNotMatch(JSON.stringify(final.agent2),/secret-|bad-client-state/);
    if (frames.length===2) assert.doesNotMatch(JSON.stringify(final.output),/secret-interpretation/);
  }
  assert.equal(calls,2);
});

test('cropping history cannot certify a hidden page, but retained source text remains citable', async t => {
  const a = screen(null, {words:'x'.repeat(48_000)});
  const b = screen(a,{words:'Current'});
  t.mock.property(process,'env',{...process.env,DEEPSEEK_API_KEY:'offline',DEEPSEEK_API_URL:''});
  let typed = false;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const request = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.deepEqual(request.omitted_history_views,[1]);
    assert.equal(request.trajectory[0].after.omitted,true);
    assert.deepEqual(request.local_activity.evidence,typed ? [1,2] : [2]);
    assert.equal(request.trajectory[0].event.input,typed ? 'real query' : undefined);
    const p = proposal([1,2],[goal('browse',[2])]);
    return Response.json({model:'fixture',choices:[{message:{content:JSON.stringify(p)}}]});
  });
  const omitted = await predict([a,b]);
  assert.equal(present(omitted.output).scene.task_type,null);
  assert.equal(omitted.output.observed.omitted_history_views, undefined);
  assert.equal(primary(omitted.output).action,'browse');
  typed = true;
  a.action = {type:'edit',app_id:'shop',region:'real query'};
  a.kind = 'user_action';
  const retained = await predict([a,b]);
  assert.equal(present(retained.output).scene.status,'insufficient');
  assert.deepEqual(retained.output.current_task.evidence,[1,2]);
});

test('a mutable early consumer cannot edit the recognition request, model inputs never contain session judgments', async () => {
  const a = screen(), b = screen(a,{action:{type:'tap'}});
  const h = createPredictionSession();
  const { predict: deliver } = await import('../demo/engine.mjs');
  const { output } = await deliver([a,b],[],async payload=>{
    assert.equal(payload.trajectory.at(-1).event.association.target.label,'Panel');
    assert.equal(payload.trajectory.at(-1).delta.image_bytes,'changed');
    return {model:'offline',proposal:proposal([2],[goal('save',[2],{support:'supported'})])};
  },{sessionState:h,onForecast(packet){
    assert.equal(packet.observed.events, undefined);
    packet.observed.foreground_app_id = 'Changed';
    packet.scene.evidence.push(99);
    packet.intent.candidates.push({ action: 'malformed' });
  }});
  assert.deepEqual(output.scene.evidence, [2]);
  assert.equal(output.intent.candidates[0].support,'inferred');
  assert.equal(output.observed.foreground_app_id,'shop');
});

test('model outputs and isolated sessions do not leak across an unknown app or an intervening missing screen', async () => {
  const a = screen(null,{tag:'task',action:{type:'tap'}});
  const b = screen(a,{app:null,words:'Elsewhere'});
  const c = screen(b,{tag:'task'});
  const h = createPredictionSession();
  await run(h,[a],proposal([1],[goal('browse',[1])]));
  const untrusted = await run(h,[a,b],proposal([2],[goal('browse',[1,2])]));
  assert.equal(primary(untrusted),null);
  const back = await run(h,[a,b,c],proposal([3],[goal('browse',[1,3])]));
  assert.deepEqual(back.user_intents,[]);
  const empty = createPredictionSession();
  assert.equal(empty.inspect(),null);
  assert.deepEqual((await run(empty,[a,b,c],proposal([3]))).user_intents,[]);
});

test('only a matching device receipt can ground a goal, and a replayed UI tap does not gain support', async () => {
  const {observedTap} = await import('./fixtures/executed.mjs');
  const a = screen(), b = screen(a,{action:{type:'tap'}});
  observedTap(a,b,'browse','product',null,'real-device-ref');
  Object.assign(a.ui,{window:'source',view:'old'});
  Object.assign(b.ui.before,{window:'source',view:'old'});
  const p = proposal([2],[goal('browse',[2],{support:'supported'})]);
  const weak = await run(null,[a,b],p);
  assert.equal(weak.user_intents[0].support,'inferred');
  a.ui.clock = b.ui.clock = 'device';
  const verified = await run(null,[a,b],p);
  assert.equal(prepare([a,b]).events[1].association.status,'verified');
  assert.equal(verified.user_intents[0].support,'supported');
  b.action.label = 'wrong';
  const wrong = await run(null,[a,b],p);
  assert.equal(wrong.user_intents[0].support,'inferred');
  assert.equal(prepare([a,b]).events[1].operation,undefined);
  assert.equal(wrong.next_actions.length,0);
});

test('a mismatched optional action is dropped without sacrificing an independently grounded intent', async () => {
  const entities = {x:{type:'product',object_ref:'x'}, y:{type:'product',object_ref:'y'}};
  const targets = {k:{actions:['tap'],label:'View',entity_ref:'y'}};
  const a = screen(null,{entities,targets});
  const out = await run(null,[a],proposal([1],[goal('browse',[1],{entity:'x',actions:['k']})],{actions:['k']}));
  assert.equal(out.user_intents[0].object_id,'obj_1');
  assert.equal(present(out).scene.status,'insufficient');
  assert.equal(present(out).intent.status,'insufficient');
  assert.deepEqual(out.next_actions,[]);
  assert.equal(present(out).next_actions, undefined);
});

test('a withdrawal preceding any candidate remains a scoped veto, even if the reader later fails', async () => {
  const entities = {x:{type:'product',name:'Same name',object_ref:'x'}};
  const checkout = {task:'product_purchase',stage:'checkout'};
  const words = '确认订单 · Same name';
  const a = screen(null,{entities, action:{type:'instruction',object_ref:'x',region:'Do not buy x'}});
  const b = screen(a,{words,entities,action:{type:'tap'},targets:{
    k:{actions:['tap'],operation:'purchase',label:'Buy x',entity_ref:'x'}
  }});
  const h = createPredictionSession();
  const negative = {seq:1,quote:'Do not buy',action:'purchase',object_type:'product',entity:'x',state:'deny'};
  const opts = {requestEvidence:bindRequestEvidence(prepare([a]),[negative])};
  await run(h,[a],proposal([1]),opts);
  assert.deepEqual(h.inspect().hypotheses,[]);
  const result = await run(h,[a,b],proposal([2],[goal('purchase',[2],{entity:'x',actions:['k']})],{...checkout,actions:['k']}),
    {interpret:fail});
  assert.deepEqual(result.user_intents,[]);
  assert.deepEqual(result.next_actions,[]);
  const c = screen(b,{words,entities:{x:{...entities.x,object_ref:'other'}},action:{type:'tap'}});
  const other = await run(h,[a,b,c],proposal([3],[goal('purchase',[3],{entity:'x'})],checkout));
  assert.equal(primary(other).action,'purchase');
  assert.equal(primary(other).support,'inferred');
});

test('editing a different task while paused does not replace the original condition', async () => {
  const a = screen(null,{tag:'shopping',action:{type:'edit',region:'cone'}});
  const b = screen(a,{app:'mail',action:{type:'switch_app',region:'Mail'}});
  const c = screen(b,{app:'mail',action:{type:'edit',region:'send to Alex'}});
  const d = screen(c,{tag:'shopping',action:{type:'switch_app',region:'Shop'}});
  const h = createPredictionSession();
  await run(h,[a],proposal([1],[goal('browse',[1])]));
  await run(h,[a,b,c],proposal([3]));
  const back = await unavailable(h,[a,b,c,d]);
  assert.deepEqual(back.user_intents.map(r=>[r.action,r.evidence,r.origin]),[['browse',[1],'retained']]);
  assert.equal(h.inspect().hypotheses[0].reason,'resumed');
});

test('implicit, unanimous control bindings keep distinct goals and their action links across views', async () => {
  const entities = { x: { type: 'product', object_ref: 'x' }, y: { type: 'product', object_ref: 'y' } };
  const targets = {
    a: { actions: ['tap'], label: 'View X', entity_ref: 'x' },
    b: { actions: ['tap'], label: 'View Y', entity_ref: 'y' }
  };
  const a = screen(null, { entities, targets }), b = screen(a, { entities, targets, action: { type: 'tap' } });
  const session = createPredictionSession();
  const description = '用户可能想了解该商品。';
  for (const frames of [[a], [a,b]]) {
    const seq = frames.length, actions = ['a','b'];
    const goals = actions.map(key => goal('browse', [seq], { description, actions: [key] }));
    const out = await run(session, frames, proposal([seq], goals, { actions }));
    assert.equal(primary(out), null);
    assert.equal(present(out).intent.description,description);
    assert.equal(present(out).intent.candidates.length,1);
    assert.deepEqual(out.user_intents.map(g => [g.object_id, g.origin]), [['obj_1', 'current'], ['obj_2', 'current']]);
    assert.deepEqual(out.next_actions.map(a => a.intent_ids), out.user_intents.map(g => [g.id]));
  }
  assert.equal(session.inspect().hypotheses.length, 2);
});

test('an old grade cannot give one of two newly inferred goals a stronger claim', async () => {
  const entities = { x: { object_ref: 'stable', type: 'product', name: 'A' } };
  const a = screen(null, { entities, action: { type: 'instruction', object_ref: 'stable', region: 'Share A' } });
  const b = screen(a, { entities, action: { type: 'tap' } });
  const h = createPredictionSession();
  const directive = { seq: 1, quote: 'Share A', state: 'affirm', action: 'share', object_type: 'product', entity: 'x' };
  const opts = frames => ({ requestEvidence: bindRequestEvidence(prepare(frames), [directive]) });
  const description = '用户可能想分享该商品。';
  const one = await run(h, [a], proposal([1], [
    goal('share', [1], { entity: 'x', support: 'supported', description })]), opts([a]));
  assert.equal(primary(one).support, 'supported');
  const two = await run(h, [a,b], proposal([2], [
    goal('share', [2], { entity: 'x', description }),
    goal('save', [2], { entity: 'x', description: '用户可能想收藏该商品。' })]), opts([a,b]));
  assert.equal(primary(two), null);
  assert.deepEqual(two.user_intents.map(g => g.support), ['inferred','inferred']);
});

test('a corrected privacy flag or hidden new edit invalidates any earlier input-dependent judgment', async () => {
  const a = screen(null, { action: { type: 'edit', region: '项目汇报' } });
  const p = proposal([1], [goal('read', [1], { object_type: 'content', description: '用户可能在准备项目汇报。' })]);
  for (const revise of [true,false]) {
    const h = createPredictionSession();
    await run(h, [a], p);
    const corrected = structuredClone(a);
    corrected.action.sensitive = true;
    const next = screen(a, { action: { type: 'edit', region: '新材料', sensitive: true } });
    const out = await unavailable(h, revise ? [corrected] : [a, next]);
    assert.deepEqual(out.user_intents, []);
    assert.doesNotMatch(JSON.stringify(present(out)), /项目汇报/);
  }
});
