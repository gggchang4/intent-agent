import assert from 'node:assert/strict';
import test from 'node:test';
import { prepare, forecast } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import {present} from '../demo/delivery/output.mjs';
import {decision,withChoices} from '../demo/forecast/ranking/destination.mjs';
import {gated,scored} from '../demo/forecast/ranking/dependency.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import routingExample from './fixtures/dependency.json' with {type:'json'};

const sample=structuredClone(routingExample);
const {frames,installedApps,appProfiles}=sample;
const current=frames.at(-1).context.foreground_app_id;
const from=frames[0].context.foreground_app_id;
const target=sample.expected;
const options={installedApps,appProfiles,semanticFusion:'dependency'};
const answer={need:'handoff',target,route:'direct',cue:'request',capability:'navigation',
  evidence_seq:[1,2],order:[target,from]};
const payload=withChoices(prepare(frames,[],options),appProfiles);
const stub=async()=>({model:'fixture',proposal:{actions:[],task:'other',intent:null,destination:answer}});
const base=[{app_id:'a3',score:.65},{app_id:from,score:.25},{app_id:target,score:.10}];

test('candidate-specific information competes across singleton roles',()=>{
  const d=decision(payload,answer);
  const w=Array(12).fill(0);w[4]=Math.log(8);
  assert.equal(d.supported,true);
  const {ranking:r,reason}=gated(base,from,d,w);
  assert.equal(reason,'applied');
  assert.equal(r[0].app_id,target);
  assert.ok(Math.abs(r[0].score-.8/1.7)<1e-12);
  assert.equal(gated(base,from,{...d,route:'unknown'},w).reason,'unverified_route');
  assert.equal(gated(base,from,{...d,cue:'none'},w).ranking,base);
  assert.equal(base[0].score,.65);
  assert.deepEqual(scored(base,from,d,Array(12).fill(0)).map(x=>x.app_id),base.map(x=>x.app_id));
});

test('do not reveal prior order and reject unsupported claims or stale event references',()=>{
  assert.ok(payload.app_choices.every(c=>c.id!==current));
  assert.ok(payload.app_choices.every(c=>c.id!=='home'));
  assert.doesNotMatch(JSON.stringify(payload.app_choices),/rank_weight|score|user_ref/);
  const reversed=withChoices(prepare(frames,[],{installedApps:installedApps.toReversed()}),appProfiles);
  assert.deepEqual(reversed.app_choices,payload.app_choices);
  const check=overrides=>decision(payload,{...answer,...overrides}).reason;
  assert.equal(check({order:[current]}),'invalid_candidate');
  assert.equal(check({target:'invented'}),'invalid_target');
  assert.equal(check({need:'resume'}),'invalid_source');
  assert.equal(check({evidence_seq:[9999]}),'unbound');
  assert.equal(check({order:['home']}),'invalid_candidate');
  assert.equal(check({order:[]}),'abstained');
  assert.equal(check({route:'via_home'}),'valid');
  assert.equal(check({route:'via_home',order:[from,target]}),'conflict');
  assert.equal(check({target:'home'}),'invalid_target');
  assert.equal(check({order:['com.ohos.sceneboard']}),'invalid_candidate');
  assert.equal(gated(base,from,decision(payload,{...answer,route:'via_home'}),
    Array.from({length:12},(_,i)=>i===6?Math.log(8):0)).ranking[0].app_id,target);
});

test('no user history required, one inference, ranking kept out of Agent 2 internals',async t=>{
  const before=structuredClone(frames);
  const call=t.mock.fn(stub);
  const r=await predict(frames,[],call,options);
  assert.equal(call.mock.callCount(),1);
  assert.equal(r.dependency.decision.reason,'valid');
  assert.equal(r.dependency.profile,'directory');
  assert.equal(call.mock.calls[0].arguments[0].app_choices.length,installedApps.length-1);
  assert.equal(r.output.foreground_forecast.candidate_count,installedApps.length-1);
  const agent2=toAgent2(present(r.output));
  assert.deepEqual(agent2.semantic.next_app.app_ids, r.output.foreground_forecast.destinations.map(r => r.app_id));
  assert.doesNotMatch(JSON.stringify(agent2),/app_choices|evidence_seq|dependency|rank_weight/);
  const f=forecast(frames,options).foreground_forecast;
  const shadow=await predict(frames,[],stub,{...options,semanticFusion:'shadow'});
  assert.deepEqual(shadow.output.foreground_forecast,f);
  assert.deepEqual(shadow.dependency.destinations,r.dependency.destinations);
  assert.deepEqual({...r.output.foreground_forecast,destinations:f.destinations},f);
  assert.deepEqual(frames,before);
});

test('invalid proposal, timeout and missing alternatives leave the prior untouched',async()=>{
  const prior=forecast(frames,options).foreground_forecast;
  const slow=async()=>{throw new DOMException('late','TimeoutError')};
  const late=await predict(frames,[],slow,options);
  assert.equal(late.dependency.reason,'timeout');
  assert.deepEqual(late.output.foreground_forecast,prior);
  const bad=await predict(frames,[],async()=>({model:'fixture',proposal:{
    actions:[],task:null,intent:null,destination:{...answer,evidence_seq:[8]}
  }}),options);
  assert.deepEqual(bad.output.foreground_forecast,prior);
  const solo=await predict(frames,[],stub,{...options,installedApps:[]});
  assert.equal(solo.dependency.reason,'no_alternative');
  const normal=await predict(frames,[],stub);
  assert.equal(normal.dependency,undefined);
  assert.equal(normal.output.foreground_forecast.candidate_count,1);
});

test('prefix-only has visible apps but cannot read prior sessions',async()=>{
  const input=structuredClone(frames);
  input.at(-1).context.previous_completed_sessions=[['other','private']];
  const config={prefixOnly:true,semanticFusion:'dependency'};
  const f=forecast(input,config).foreground_forecast;
  assert.equal(f.candidate_scope,'prefix_only');
  assert.deepEqual(f.destinations.map(x=>x.app_id).sort(),[from]);
  assert.throws(()=>prepare(input,[],{...config,installedApps:[]}),/prefixOnly/);
  assert.throws(()=>prepare(input,[],{...config,foregroundHistory:[{}]}),/prefixOnly/);
  const r=await predict(input,[],async p=>{
    assert.ok(!('previous_completed_sessions' in p.context));
    return stub();
  },config);
  assert.equal(r.dependency.reason,'no_alternative');
  assert.equal(input.at(-1).context.previous_completed_sessions.length,1);
});

test('switching from one app to another also needs a grounded route',()=>{
  const apps=[{app_id:from,score:.41},{app_id:target,score:.40},{app_id:'a3',score:.19}];
  const d=decision(payload,{...answer,target:null,route:'unknown',need:'local',cue:'control'});
  const w=Array(12).fill(0);
  w[1]=1;
  assert.equal(gated(apps,from,d,w).reason,'unverified_route');
  assert.deepEqual(gated(apps,from,d,w).ranking,apps);
});
