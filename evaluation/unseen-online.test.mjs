import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assembleBase,prepare} from '../demo/engine.mjs';
import {phoneSamples} from './fusion-phone.mjs';
import {assessArrival,loadOnline,replayOnline} from './unseen-online.mjs';

// Invented test-only fixture for the natural collector contract. The archived
// scripted phone experiment is always identified separately below.
function sample(i=0,phase='test',user='owner') {
  const iso = ms=>new Date(1700000000000+i*10000+ms).toISOString();
  const frame = (seq,app,t) => ({schema_version:1,session:user+'-'+i,seq,revision:0,
    kind:'state_change',action:null,event_at:iso(t),available_at:iso(t+50),
    context:{user_ref:user,foreground_app_id:app},system_actions:['back'],current_view:null});
  const frames=[frame(1,'messages',0),frame(2,'map',500)];
  frames[1].current_view={app_id:'map',app:'地图',app_build:'v1',window:'w1',id:'v2',page:'地点详情',
    entities:{e1:{type:'地点',name:'示例'}},
    targets:{r:{actions:['tap'],operation:'view_routes',label:'路线',entity_ref:'e1'}}};
  const raw=assembleBase(prepare(frames),{task:'place_lookup',stage:'details',intent:'check_route',actions:['r']});
  const next=frame(3,'calculator',2000);
  return {frames,raw,next,phase,source:'natural',deidentified:true,model:'test-model',predicted_at:iso(1500),
    audit:{verified:true,verified_at:iso(2200),execution_status:'succeeded',receipt_id:user+'-'+i}};
}

test('scripted phone replay censors terminal desktop receipts without inventing a source or destination',async()=>{
  const samples=phoneSamples().map(r=>({...r,source:'scripted'}));
  const report=await replayOnline(samples);
  assert.equal(report.source,'scripted');
  assert.deepEqual(report.noTarget,{learn:6,test:6});
  assert.deepEqual([report.learn,report.n,report.timing.ready],[6,8,8]);
  for(const name of ['prior','page','exact','nearest','semantic','adaptive']) {
    assert.equal(report.modes[name].top1,8);
    assert.equal(report.modes[name].top3,8);
    assert.equal(report.modes[name].matched,0);
  }
});

test('indirect receipts bind the first different application and expire at the intervening desktop',async()=>{
  const indirect=(i,phase)=>{
    const r=sample(i,phase),end=r.next;
    const step=(seq,app,offset)=>({...end,seq,
      event_at:new Date(Date.parse(end.event_at)-offset).toISOString(),
      available_at:new Date(Date.parse(end.available_at)-offset).toISOString(),
      context:{...end.context,foreground_app_id:app}});
    r.next=[step(3,'home',400),step(4,'map',200),{...end,seq:5}];
    return r;
  };
  const early=indirect(1),late=indirect(2),censored=indirect(3);
  late.predicted_at=late.next[0].event_at;
  censored.next.pop();
  const result=await replayOnline([indirect(0,'learn'),early,late,censored]);
  assert.equal(result.n,2);
  assert.equal(result.noTarget.test,1);
  assert.equal(result.modes.semantic.matched,1);
  assert.equal(result.timing.late,1);
  for(const invalid of ['screen_off','locked','otherApp']){
    const r=indirect(4);
    r.next[1].context.foreground_app_id=invalid;
    await assert.rejects(replayOnline([r]),/first different app/);
  }
});

test('the first deadline wins, equality is too late and a lost result has no latency',()=>{
  const r=sample();
  assert.deepEqual(assessArrival(r),{status:'ready',latency_ms:950,lead_ms:500});
  assert.equal(assessArrival(r,{deadlineMs:950}).status,'late');
  assert.equal(assessArrival({...r,predicted_at:r.next.event_at}).status,'late');
  assert.equal(assessArrival({...r,invalidated_at:r.predicted_at}).status,'stale');
  assert.equal(assessArrival({...r,invalidated_at:r.predicted_at},{deadlineMs:500}).status,'late');
  assert.deepEqual(assessArrival({...r,raw:null,predicted_at:null}),
    {status:'missing',latency_ms:null,lead_ms:null});
  assert.throws(()=>assessArrival(r,{deadlineMs:NaN}));
});

test('missing, late and stale results remain in the denominator without semantic votes',async()=>{
  const rows=[sample(0,'learn'),sample(1),sample(2),sample(3),sample(4)];
  rows[2].predicted_at=rows[2].next.event_at;
  rows[3].invalidated_at=rows[3].predicted_at;
  delete rows[4].raw;
  delete rows[4].predicted_at;
  const {n,modes,timing}=await replayOnline(rows);
  assert.equal(n,4);
  assert.deepEqual(timing,{ready:1,late:1,stale:1,missing:1,
    latency_ms:{n:3,p50:950,p95:1450},lead_ms:{n:1,p50:500,p95:500}});
  assert.equal(modes.semantic.matched,1);
  assert.equal(modes.exact.matched,4);
  assert.equal(modes.adaptive.top1,modes.prior.top1);
  rows[0].raw=null;
  delete rows[0].predicted_at;
  const blank=await replayOnline(rows);
  assert.equal(blank.modes.semantic.matched,0);
  assert.equal(blank.modes.page.matched,4);
});

test('test labels never enter history and user histories do not cross',async()=>{
  const rows=[sample(0,'learn'),sample(1),sample(2),sample(3,'test','other')];
  const cold=await replayOnline(rows.slice(1));
  assert.equal(cold.modes.page.matched,0);
  assert.equal(cold.modes.prior.top1,0);
  const personal=await replayOnline(rows);
  assert.equal(personal.users,2);
  assert.equal(personal.modes.page.matched,2);
  assert.equal(personal.modes.semantic.matched,2);
});

test('novelty uses the actual user, build and app path before the page and trace',async()=>{
  const rows=[sample(0,'learn'),...Array.from({length:5},(_,i)=>sample(i+1))];
  for (const row of rows) row.raw=row.predicted_at=null;
  rows[1].frames[1].current_view.app_build='v2';
  rows[2].frames[1].current_view={app_id:'map',app_build:'v1',id:'v3',window:'w1',
    page:'XYZ',entities:{},targets:{}};
  rows[3].frames[0].current_view={app_id:'messages',app_build:'v1',window:'a',id:'a1',
    page:'新入口',entities:{},targets:{}};
  rows[4].frames[1].current_view=null;
  const {byNovelty,modes}=await replayOnline(rows);
  assert.deepEqual(Object.values(byNovelty).map(g=>g.n),[1,1,1,1,1]);
  assert.equal(modes.nearest.matched,2);
  for(const [method,metric] of Object.entries(modes))
    assert.equal(Object.values(byNovelty).reduce((n,g)=>n+g.top1[method],0),metric.top1);
  for(const g of Object.values(byNovelty)) assert.equal(g.net_vs_nearest,g.top1.adaptive-g.top1.nearest);
});

test('a verified switch expires for every control after 30 days, including the first expired millisecond',async()=>{
  const atLimit=30*86400000+2000;
  for (const delta of [0,1]) {
    const {byNovelty,modes}=await replayOnline([sample(0,'learn'),sample((atLimit+delta)/10000)]);
    assert.equal(byNovelty.new_path.n,delta);
    assert.equal(byNovelty.seen_trace.n,1-delta);
    for(const name of ['page','exact','nearest','semantic'])assert.equal(modes[name].matched,1-delta);
  }
});

test('the 4096-event window evicts baseline opportunities with the corresponding app switches',async()=>{
  const rows=[sample(0,'learn')];
  for(let i=1;i<=125;i++){
    const row=sample(i,'learn');
    row.raw=row.predicted_at=null;
    const [first,last]=row.frames;
    last.seq=32;
    last.current_view.app_build='other';
    row.next.seq=33;
    row.frames=[first,...Array.from({length:30},(_,j)=>({...first,seq:j+2,
      event_at:new Date(Date.parse(first.event_at)+j+1).toISOString()})),last];
    rows.push(row);
  }
  const {byNovelty,modes}=await replayOnline([...rows,sample(126)]);
  assert.equal(byNovelty.new_path.n,1);
  for(const name of ['page','exact','nearest','semantic']) assert.equal(modes[name].matched,0);
});

test('reject unverifiable timing, switched owners, wrong windows, future revisions and mixed sources',async()=>{
  for (const mutate of [
    r=>delete r.deidentified, r=>delete r.source, r=>delete r.predicted_at,
    r=>r.audit.verified=false, r=>r.audit.execution_status='failed',
    r=>r.audit.receipt_id='',r=>delete r.audit.verified_at,
    r=>r.audit.verified_at=r.next.event_at,r=>r.audit.predicted_at=r.next.event_at,
    r=>r.next.seq++,r=>r.next.session='foreign',r=>r.next.context.foreground_app_id='map',
    r=>r.frames[0].context.user_ref='someone',r=>r.frames.reverse(),
    r=>r.frames[0].available_at=r.next.available_at,r=>r.predicted_at=r.frames[1].event_at,
    r=>r.predicted_at='2026-02-30T00:00:00Z',r=>r.model='local',r=>r.raw.basis={},
    r=>r.raw.observed.view='stale',r=>r.raw.observed.events.pop(),r=>r.raw.revision++,
    r=>r.raw.next_actions[0].target_id='missing',r=>r.raw.current_task.app_id='old',
    r=>r.raw.current_task.object.name='old',r=>r.raw.conditional_tasks=[]
  ]){
    const row=sample(); mutate(row);
    await assert.rejects(replayOnline([row]),/record 1/,String(mutate));
  }
  const duplicate=sample(1);
  duplicate.audit.receipt_id=sample().audit.receipt_id;
  await assert.rejects(replayOnline([sample(),duplicate]),/receipt/);
  await assert.rejects(replayOnline([sample(),sample(1,'learn')]),/learning after test/);
  await assert.rejects(replayOnline([sample(1),sample()]),/overlapping session/);
  await assert.rejects(replayOnline([sample(),{...sample(1),source:'scripted'}]),/mixed source/);
});

test('local JSONL only, parse errors and summary do not expose raw content',async t=>{
  assert.throws(()=>loadOnline('https://example.invalid/data.jsonl'));
  assert.throws(()=>loadOnline('\\\\server\\archive.jsonl'));
  const folder=mkdtempDisposableSync(join(tmpdir(),'agent1-replay-'));
  t.after(()=>folder.remove());
  const file=join(folder.path,'observations.jsonl'),row=sample();
  row.raw.summary='private sample';
  writeFileSync(file,JSON.stringify(row)+'\r\n');
  const report=await replayOnline(loadOnline(file));
  assert.equal(report.n,1);
  assert.doesNotMatch(JSON.stringify(report),/private sample|owner|calculator/);
  writeFileSync(file,'private sample not JSON');
  assert.throws(()=>loadOnline(file),e=>/line 1/.test(e.message)&&!e.message.includes('private'));
});
