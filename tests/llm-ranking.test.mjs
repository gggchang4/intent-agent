import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import {present} from '../demo/delivery/output.mjs';
import {readAgent2,toAgent2} from '../demo/agent2.mjs';
import {localProposal} from '../demo/observation/requests.mjs';
import routingExample from './fixtures/dependency.json' with {type:'json'};
import explicit from './fixtures/forecast.json' with {type:'json'};
import { observed, share } from './fixtures/request-evidence.mjs';
import {systemPrompt} from '../demo/context/prompt.mjs';

const input=structuredClone(routingExample);
const config={installedApps:input.installedApps,appProfiles:input.appProfiles,semanticFusion:'llm_final'};
const {frames}=input;
const prior=forecast(frames,config).foreground_forecast;
const ids=xs=>xs.map(x=>x.app_id);
const pool=ids(prepare(frames,[],config).foregroundState.pool);
const order=pool.slice(-3).reverse();
const answer=(order,fields={})=>({model:'stub',proposal:{task:'place_lookup',stage:'details',
  intent:'check_route',actions:[],destination:{order},...fields}});
const gate={enabled:true,nowMs:10,deadlineMs:11};

test('模型可将统计前三之外的应用提到第一，Agent 2 保留顺序和版本，拒收过期结果',async t=>{
  const call=t.mock.fn(async p=>{
    assert.equal(p.destination_mode,'llm_final');
    assert.deepEqual(p.app_choices.map(x=>x.id).sort(),pool.toSorted());
    return answer(order);
  });
  assert.ok(!ids(prior.destinations).includes(order[0]));
  const r=await predict(frames,[],call,config);
  assert.equal(call.mock.callCount(),1);
  assert.equal(r.ranking.source,'model');
  assert.equal(r.dependency,undefined);
  assert.deepEqual(r.ranking.prior,prior.destinations);
  const packet=r.output.foreground_forecast;
  assert.deepEqual(ids(packet.destinations),order);
  assert.deepEqual(packet.destinations.map(c=>c.rank_weight),[.5,1/3,1/6]);
  assert.deepEqual(packet.timing,prior.timing);
  assert.deepEqual(packet.outside,prior.outside);
  assert.equal(packet.candidate_count,pool.length);
  const a=toAgent2(present(r.output)),last=frames.at(-1);
  assert.equal(packet.rank_source,'model');
  assert.deepEqual(readAgent2(a,last,gate).next_app.app_ids,order);
  assert.equal(readAgent2(a,{...last,seq:last.seq+1},gate),null);
  assert.equal(readAgent2(a,last,{...gate,nowMs:11}),null);
  assert.doesNotMatch(JSON.stringify(a),/app_prior|app_choices|priorScores|path_departures/);
  assert.deepEqual(forecast(frames,config).foreground_forecast,prior);
});

test('拒绝越界、重复、空答、长度错误，不丢失独立语义或偷换权重',async()=>{
  for(const [rank,reason] of [
    [[...order,'invalid'],'invalid_count'],[order.slice(1),'invalid_count'],
    [[order[0],order[0],order[2]],'duplicate'],[[],'abstained'],[null,'abstained'],
    ['A','malformed'],...['home','locked','com.ohos.sceneboard','unknown_id',prior.current_app_id]
      .map(id=>[[id,...order.slice(1)],'invalid_candidate'])
  ]){
    const r=await predict(frames,[],async()=>answer(rank),config);
    assert.equal(r.ranking.reason,reason);
    assert.equal(r.ranking.source,'fallback');
    assert.equal(r.output.user_intents[0].intent_type,'check_route');
    assert.deepEqual(r.output.foreground_forecast.destinations,prior.destinations);
    assert.equal(r.output.foreground_forecast.weight_kind,'statistical');
  }
});

test('模型动作引用错误与应用排序独立验证',async()=>{
  const r=await predict(frames,[],async()=>answer(order,{actions:['unknown-button']}),config);
  assert.equal(r.ranking.source,'model');
  assert.equal(r.ranking.semantic_invalid,true);
  assert.deepEqual(r.output.next_actions,[]);
  assert.deepEqual(ids(r.output.foreground_forecast.destinations),order);
});

test('异步期间修改帧不会改变模型结果或统计回退的截点',async()=>{
  for(const failure of [null,'TimeoutError','TypeError']){
    const log=structuredClone(frames),last=log.at(-1);
    const request=predict(log,[],async()=>{
      await Promise.resolve();
      if(failure)throw new DOMException('late',failure);
      return answer(order);
    },config);
    last.revision++;
    last.context.foreground_app_id='later';
    const r=await request;
    assert.equal(r.ranking.reason,!failure?'valid':failure==='TimeoutError'?'timeout':'unavailable');
    assert.equal(r.output.revision,frames.at(-1).revision);
    assert.equal(readAgent2(toAgent2(present(r.output)),last,gate),null);
    if(failure)assert.deepEqual(r.output.foreground_forecast.destinations,prior.destinations);
  }
});

test('无行为线索时仍交给模型选择。两款全选，单款或无可选项不算作模型决策',async()=>{
  const f=structuredClone(frames.at(-1));
  Object.assign(f,{current_view:null,kind:'state_change',action:null,system_actions:[]});
  f.context={foreground_app_id:'B',ongoing:[]};
  assert.ok(localProposal(prepare([f])));
  for(const [apps,source] of [[['A','C'],'model'],[['A'],'single'],[[],'none']]){
    const run=await predict([f],[],async()=>answer(['C','A']),{semanticFusion:'llm_final',installedApps:apps});
    assert.equal(run.ranking.source,source);
    if(source==='model')assert.deepEqual(ids(run.output.foreground_forecast.destinations),['C','A']);
    if(source==='none')assert.equal(toAgent2(present(run.output)).semantic.next_app.status,'no_candidates');
  }
});

test('不读取未来帧，旧模式和旧提示词保持独立',async()=>{
  const later=structuredClone(frames.at(-1));later.seq++;
  later.event_at=later.available_at=new Date(Date.parse(later.event_at)+5000).toISOString();
  later.context.foreground_app_id='future_app';later.current_view=null;
  const r=await predict([...frames,later],[],async p=>{
    assert.doesNotMatch(JSON.stringify(p),/future_app/);return answer(order);
  },{...config,asOf:frames.at(-1).available_at});
  assert.equal(r.ranking.source,'model');
  assert.equal(r.output.through_seq,frames.at(-1).seq);
  assert.match(systemPrompt('llm_final'),/path_departures/);
  for(const mode of [undefined,'direct','dependency'])assert.doesNotMatch(systemPrompt(mode),/path_departures/);
  const old=await predict(frames,[],async()=>answer(order),{installedApps:input.installedApps});
  assert.equal(old.ranking,undefined);
  assert.deepEqual(old.output.foreground_forecast,prior);
});

test('明确请求可进入先验，但生产调用仍由大模型最终排序，并且只调用一次',async t=>{
  const {frames,memory=[],...opts}=explicit;
  Object.assign(opts, observed(frames, share));
  const ctx=prepare(frames,memory,opts);
  assert.ok(ctx.request);
  const rank=ids(ctx.foregroundState.pool).reverse().slice(0,3);
  const env={...process.env};
  t.after(()=>{
    for(const key of ['DEEPSEEK_API_KEY','DEEPSEEK_API_URL']){
      if(env[key]===undefined)delete process.env[key];
      else process.env[key]=env[key];
    }
  });
  process.env.DEEPSEEK_API_KEY='offline-test';
  process.env.DEEPSEEK_API_URL='https://api.deepseek.com';
  const fake=t.mock.method(globalThis,'fetch',async(_,req)=>{
    const body=JSON.parse(req.body);
    assert.equal(body.messages[0].content,systemPrompt('llm_final'));
    assert.equal(body.temperature,0);
    assert.equal(body.thinking.type,'disabled');
    return Response.json({model:'stub',choices:[{message:{content:JSON.stringify(answer(rank).proposal)}}]});
  });
  const run=await predict(frames,memory,undefined,{...opts,semanticFusion:'llm_final'});
  assert.equal(fake.mock.callCount(),1);
  assert.equal(run.ranking.source,'model');
  assert.deepEqual(ids(run.output.foreground_forecast.destinations),rank);
  assert.notEqual(rank[0],ctx.foreground.destinations[0].app_id);
});
