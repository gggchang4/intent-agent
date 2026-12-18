// Offline only. Run with Node 24 from the project root:
// node evaluation/capability-app.mjs <recordings> <V8 archive> [--write|--check]
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {hash} from './benchmark.mjs';
import {savedDefault,signature} from './capability-default.mjs';
import {forecastData} from './forecast-data.mjs';
import {contextPeople} from './real-context.mjs';
import {partition} from './real-sequence.mjs';
import {request,samples} from './dependency-traces.mjs';
import {fingerprint,loadAnswers} from './dependency-capture.mjs';
import {isApp,openingClock} from '../demo/app-visits.mjs';
import {pathForecast} from '../demo/path-forecast.mjs';
import {engineVersion,prepare,predict} from '../demo/engine.mjs';
import {model,systemPrompt} from '../demo/model.mjs';
import {fuseForeground} from '../demo/semantic-fusion.mjs';
import {localProposal} from '../demo/refine.mjs';

const file=name=>new URL(name,import.meta.url);
const json=name=>JSON.parse(readFileSync(file(name)));
const ids=pool=>pool.map(c=>c.app_id);
const count=(rows,condition)=>rows.filter(condition).length;
const pct=(n,d)=>d?+(100*n/d).toFixed(5):null;
const output='capability-app.json';

function audit(archive) {
  const bytes=readFileSync(join(archive,'freeze.json')), manifest=JSON.parse(bytes);
  const sha256=hash(bytes);
  assert.equal(sha256,'4b9fa96b77e446c4fdf82b3ef61a2eacc40670b53d69e8069a295eb106428ef1');
  assert.equal(engineVersion,manifest.engineVersion);
  assert.equal(model,manifest.model);
  for(const [name,digest] of manifest.prompt)
    assert.equal(hash(systemPrompt(name==='default'?undefined:name)),digest);
  for(const [name,digest] of Object.entries(manifest.sha)){
    if(/^(demo|replay)\/.*\.(mjs|json)$/.test(name)||/^evaluation\/.*\.mjs$/.test(name)||
       /^evaluation\/(lsapp-paired|application)-results\.json$/.test(name))
      assert.equal(hash(readFileSync(file('../'+name))),digest,name);
  }
  for(const name of ['manifest.json','lsapp.jsonl','real-names.json','destination-apps-v3.jsonl'])
    assert.equal(hash(readFileSync(file('cache/'+name))),manifest.cache[name],name);
  return {sha256,engineVersion,model,network_calls:0};
}

function score(rows,key) {
  const hit=r=>r[key][0]===r.y;
  const nr=rows.filter(r=>r.from!==null&&r.from!==r.y);
  const top1=count(rows,hit),top3=count(rows,r=>r[key].includes(r.y)),non_return_hits=count(nr,hit);
  return {top1,top3,non_return_hits,hit1_pct:pct(top1,rows.length),hit3_pct:pct(top3,rows.length),
    non_return_hit1_pct:pct(non_return_hits,nr.length)};
}

function pair(rows,key,base) {
  const gain=count(rows,r=>r[key][0]===r.y&&r[base][0]!==r.y);
  const loss=count(rows,r=>r[key][0]!==r.y&&r[base][0]===r.y);
  return {gain,loss,delta_pp:pct(gain-loss,rows.length),
    changed:count(rows,r=>r[key][0]!==r[base][0]),
    changed_top3:count(rows,r=>JSON.stringify(r[key])!==JSON.stringify(r[base]))};
}

function summary(rows,methods) {
  return {n:rows.length,non_return:count(rows,r=>r.from!==null&&r.from!==r.y),
    ...Object.fromEntries(methods.map(k=>[k,score(rows,k)]))};
}

// Diagnostic only, using the actual destination after all predictions are complete.
// The four mutually exclusive buckets sum to the non-return denominator.
function nonReturnErrors(rows,key,reachable) {
  const nr=rows.filter(r=>r.from!==null&&r.from!==r.y);
  const hit=count(nr,r=>r[key][0]===r.y);
  const previous_then_truth=count(nr,r=>r[key][0]===r.from&&r[key][1]===r.y);
  const missing=count(nr,r=>!reachable(r));
  return {hit,previous_then_truth,other_ranking_error:nr.length-hit-previous_then_truth-missing,missing};
}

function lsapp() {
  const {sourceHash,train,users}=forecastData('lsapp','test');
  const ref=json('lsapp-paired-results.json');
  assert.equal(sourceHash,ref.sourceHash);
  assert.equal(users.length,ref.users.test);
  assert.equal(train.length,ref.users.train);
  const methods=['local','population'];
  const models=[pathForecast(),pathForecast(train)]; // Population counts only, fixed weights.
  const summarize=rows=>summary(rows,methods);
  const all=[],by_user=[];
  for(const {events} of users){
    const rows=[],streams=models.map(m=>m.openUser()),opening=openingClock();
    let pending,visits=0;
    for(const {app,t,s} of events){
      const event={app,t,s},visit=opening(event);
      if(visit?.from!=null){
        assert.equal(visit.from,pending.app);
        // The next observation scores a prediction made before updating either stream.
        rows.push({...pending,y:app});
      }
      const predictions=streams.map(m=>m.advance(event));
      if(!visit)continue;
      visits++;
      pending={app,from:visit.from};
      for(const [i,key] of methods.entries()){
        const pool=ids(predictions[i].destinations);
        assert.ok(pool.every(x=>isApp(x)&&x!==app));
        pending[key]=pool.slice(0,3);
        pending[key+'Pool']=new Set(pool);
      }
    }
    by_user.push({id:by_user.length+1,visits,...summarize(rows)});
    all.push(...rows);
  }
  const visits=by_user.reduce((n,r)=>n+r.visits,0);
  const groups={overall:summarize(all),first:summarize(all.filter(r=>r.from===null)),
    returning:summarize(all.filter(r=>r.from===r.y)),
    non_return:summarize(all.filter(r=>r.from!==null&&r.from!==r.y))};
  const availability={};
  for(const key of methods){
    const out_of_pool=count(all,r=>!r[key+'Pool'].has(r.y)),empty_pool=count(all,r=>!r[key+'Pool'].size);
    availability[key]={out_of_pool,empty_pool};
    assert.equal(visits,ref[key].visits);
    assert.equal(out_of_pool,ref[key].out_of_pool);
    assert.equal(empty_pool,ref[key].empty_pool);
    for(const [group,result] of Object.entries(groups)){
      const expected=ref[key][group];
      assert.equal(result.n,expected.n);
      for(const metric of ['top1','top3'])assert.equal(result[key][metric],expected.retrained[metric]);
    }
  }
  return {sourceHash,users:ref.users,scored_users:count(by_user,r=>r.n>0),visits,no_target:visits-all.length,
    availability,...groups,local_non_return_errors:nonReturnErrors(all,'local',r=>r.localPool.has(r.y)),by_user};
}

// Same recording timestamps and candidate permutation as the original capture.
// Only the engine uses the monotonic playback clock across recording boundaries.
const normalized=p=>hash(JSON.stringify({...p,trajectory:p.trajectory.map(({time,...step})=>step),
  app_choices:p.app_choices.toSorted((a,b)=>a.id.localeCompare(b.id))}));
async function atEntry(row,cache,defaults) {
  const {firstFrames,rawHistory,installedApps,profiles}=row;
  const opts={foregroundHistory:rawHistory,installedApps,appProfiles:profiles};
  const ctx=prepare(firstFrames,[],opts);
  assert.equal(ctx.taskContext?.from_app_id??null,row.from);
  assert.equal(Date.parse(ctx.last.available_at),row.firstT);
  assert.ok(firstFrames.every(f=>Date.parse(f.available_at)<=row.firstT));
  assert.ok(rawHistory.every(e=>e.user_ref===row.user&&e.s!==row.session&&
    Date.parse(e.available_at)<Date.parse(firstFrames[0].event_at)));
  assert.ok(ctx.v===null&&!ctx.request&&!localProposal(ctx));
  // With no current view, pathOf exits before reading any semantic proposal.
  // Check the gate, then execute the full default path with the frozen reply.
  assert.equal(fuseForeground(ctx,undefined,undefined,{model}),null);
  const stats=ids(ctx.foreground.destinations),pool=ids(ctx.foregroundState.pool);
  assert.ok(pool.every(id=>isApp(id)&&id!==row.app));
  const recorded=prepare(row.firstInput).payload;
  const standard=defaults.get(signature(recorded));
  assert.ok(standard);
  const clocks=p=>hash(JSON.stringify({...p,trajectory:p.trajectory.map(({time,...rest})=>rest)}));
  let adaptive=[],defaultError=standard.error??'ok',asked=0;
  if(defaultError==='ok'){
    assert.equal(standard.model,model);
    try{
      const result=await predict(firstFrames,[],async p=>{
        asked++;assert.equal(clocks(p),clocks(recorded));
        return standard;
      },opts);
      assert.equal(asked,1);
      assert.equal(result.fusion,undefined);
      adaptive=ids(result.output.foreground_forecast?.destinations??[]);
      assert.deepEqual(adaptive,stats);
    }catch(e){
      if(!/字段不完整|候选集合外/.test(e.message))throw e;
      defaultError='invalid_output';
    }
  }
  const sent=request(row);
  assert.deepEqual(sent.app_choices.map(a=>a.id).sort(),pool.toSorted());
  const reply=cache.get(fingerprint(sent));
  assert.ok(reply?.model===model&&reply.mode==='dependency');
  let calls=0;
  const replay=async payload=>{
    calls++;
    assert.equal(normalized(payload),normalized(sent));
    if(reply.answer.reason==='failed')throw new DOMException('Cached timeout','TimeoutError');
    return {model,proposal:{...reply.proposal,destination:reply.answer.reason==='valid'?reply.answer:null}};
  };
  const run=await predict(firstFrames,[],replay,{...opts,semanticFusion:'dependency'});
  assert.equal(calls,1);
  assert.equal(run.fusion,undefined);
  if(run.dependency.prior)assert.deepEqual(run.dependency.prior,ctx.foreground.destinations);
  const dependency=ids(run.output.foreground_forecast?.destinations??[]);
  const {user,session,from,y,viaHome}=row;
  return {user,session,from,y,viaHome,pathSessions:row.n,stats,adaptive,defaultError,defaultMs:standard.latency_ms,dependency,reachable:pool.includes(y),
    reason:run.dependency.reason,reply:reply.answer.reason,ms:reply.ms,tree:!!ctx.v};
}

function realGroup(rows,expected) {
  const result=summary(rows,['stats','adaptive','dependency']);
  result.sessions=new Set(rows.map(r=>r.session)).size;
  result.reachable=count(rows,r=>r.reachable);
  result.applied=count(rows,r=>r.reason==='applied');
  result.adaptive_vs_stats=pair(rows,'adaptive','stats');
  result.dependency_vs_stats=pair(rows,'dependency','stats');
  for(const key of ['n','sessions','reachable','applied'])assert.equal(result[key],expected[key]);
  assert.equal(result.non_return,expected.nonReturn);
  for(const [key,method] of [['stats','stats'],['dependency','full']]){
    const {top1,top3,nr}=expected.methods[method];
    assert.deepEqual([result[key].top1,result[key].top3,result[key].non_return_hits],[top1,top3,nr]);
  }
  assert.equal(result.dependency_vs_stats.gain,expected.semantic.gain);
  assert.equal(result.dependency_vs_stats.loss,expected.semantic.loss);
  return result;
}

async function natural(root) {
  const ref=json('application-results.json'),cache=loadAnswers(),defaults=savedDefault(),people=contextPeople(root);
  assert.equal(ref.model,model);
  const entries=[...samples(people)],rows=[];
  for(const row of entries){
    if(row.learn||!row.y)continue;
    rows.push(await atEntry(row,cache,defaults));
  }
  const visits=learn=>count(entries,r=>r.learn===learn);
  const heldOut=visits(false),learning=visits(true);
  assert.equal(heldOut,ref.heldOut.visits);
  assert.equal(learning,ref.learning.visits);
  const by_user=people.map(({user,blocks},i)=>{
    const {cut,total}=partition(blocks);
    const subset=entries.filter(r=>r.user===user);
    return {id:i+1,recordings:blocks.length,learning_sessions:cut,heldout_sessions:total-cut,
      learning_visits:count(subset,r=>r.learn),heldout_visits:count(subset,r=>!r.learn),
      ...realGroup(rows.filter(r=>r.user===user),ref.first.byUser[i])};
  });
  const group=(name,fn)=>realGroup(rows.filter(fn),ref.first[name]);
  const counts=key=>Object.fromEntries([...Map.groupBy(rows,r=>r[key])].map(([k,g])=>[k,g.length]));
  const all=realGroup(rows,ref.first.all);
  assert.equal(all.dependency_vs_stats.changed_top3,ref.first.changedTop3);
  assert.deepEqual(counts('reason'),ref.first.reasons);
  const defaultTimes=rows.map(r=>r.defaultMs).filter(Number.isFinite).sort((a,b)=>a-b);
  const latency=rows.map(r=>r.ms).sort((a,b)=>a-b);
  const quantile=p=>latency[Math.ceil(p*latency.length)-1];
  assert.equal(quantile(.5),ref.first.ms50);
  assert.equal(quantile(.95),ref.first.ms95);
  return {users:people.length,recordings:by_user.reduce((n,r)=>n+r.recordings,0),
    learning_visits:learning,learning_targets:count(entries,r=>r.learn&&r.y),
    heldout_visits:heldOut,no_target:heldOut-rows.length,
    desktop_only_sessions:by_user.reduce((n,r)=>n+r.heldout_sessions,0)-(heldOut-rows.length),
    at_entry:{current_view:count(rows,r=>r.tree),adaptive:{requests:rows.length,errors:counts('defaultError'),
        median_ms:defaultTimes[Math.ceil(defaultTimes.length*.5)-1],p95_ms:defaultTimes[Math.ceil(defaultTimes.length*.95)-1]},
      dependency:'frozen typed replies, matching model, prompt, recorded prefix and candidates',
      cache_hits:rows.length,replies:counts('reply'),gate:counts('reason'),
      original_call_ms:{median:quantile(.5),p95:quantile(.95)}},
    stats_non_return_errors:nonReturnErrors(rows,'stats',r=>r.reachable),
    all,initial:group('initial',r=>!r.from),returning:group('returning',r=>r.from===r.y),
    non_return:group('nonReturn',r=>r.from&&r.from!==r.y),direct:group('direct',r=>!r.viaHome),
    unseen:group('unseen',r=>r.pathSessions===0),sparse:group('sparse',r=>r.pathSessions<=2),
    via_home:group('viaHome',r=>r.viaHome),by_user};
}

if(import.meta.main){
  const [root,archive,flag]=process.argv.slice(2);
  assert.ok(root&&archive&&[undefined,'--check','--write'].includes(flag));
  const result={freeze:audit(archive),lsapp:lsapp(),natural:await natural(root)};
  const text=JSON.stringify(result,null,2)+'\n';
  if(flag==='--write')writeFileSync(file(output),text);
  if(flag==='--check')assert.deepEqual(result,json(output));
  console.log(JSON.stringify({lsapp:result.lsapp.overall,natural:result.natural.all},null,2));
}
