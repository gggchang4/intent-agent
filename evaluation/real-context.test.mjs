import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepare,assembleBase} from '../demo/engine.mjs';
import {requests,screen,deviceContext} from './real-context.mjs';
import {capture} from './real-context-model.mjs';
import {contextSource,compare} from './real-context-replay.mjs';
import {replayPerson} from './real-replay.mjs';

function fixture(){
  const block=(start,n)=>({sessions:Array.from({length:n},(_,k)=>{
    const i=start+k;
    return ['a','b',i%2?'a':'c'].map((app,j)=>{
      const t=Date.UTC(2026,0,1)+i*60000+j*12000;
      const ui={page:'page',text:['prefix'+i],ids:['action'+i],labels:[i%2?'播放':'搜索'],
        buttons:[],selected:[],at:t+500};
      return {t,app,last:t+11000,offset:8000,real:true,bundle:app+'-name',ui,
        previous:{...ui,at:t+8000,text:['late'+i+'-'+j]}};
    });
  })});
  return {user:'person',blocks:[block(0,12),block(12,2)]};
}

test('只提取前台可见内容，密码、验证码、透明节点和其他窗口均不进入正文',()=>{
  const node=(a,children=[])=>({attributes:a,children,_omitted:3});
  const tree=[node({focused:'true',bundleName:'b',pagePath:'main'},[
    node({text:'城市周末路线',id:'topic',clickable:'true',selected:'true'}),
    node({id:'inputPassword'},[node({text:'sensitive'})]),node({text:'验证码 723101'}),
    node({text:'hidden',opacity:'0.0000'}),node({visible:'false',text:'offscreen'})
  ]),node({text:'background'})];
  const ui=screen(tree,'b');
  assert.deepEqual(ui.text,['城市周末路线']);
  assert.deepEqual(ui.buttons,ui.text);
  assert.deepEqual(ui.selected,ui.text);
  assert.equal(screen(tree,'x'),null);
  assert.equal(screen([...tree,tree[0]],'b'),null);
});

test('只使用截点前完整触摸窗口和已采完的设备信号，以设备运行时间为准',()=>{
  const state=(end_uptime_ms,capacity)=>({sources:{
    battery:{data:{capacity},end_epoch_ms:0,end_uptime_ms}
  }});
  const touch=(start_elapsed_ms,end_elapsed_ms,op)=>({
    start_elapsed_ms,end_elapsed_ms,has_touch:true,touch_types:[op]
  });
  const query=deviceContext([touch(5,6,'early'),touch(9,10,'click'),touch(9,11,'late'),touch(8,null,'missing')],
    [state(1009,50),state(1011,48),state(null,0)],1000);
  assert.deepEqual(query(8,10),{recent_device_state:{battery:50},touch_windows_last_30s_in_app:{click:1}});
  assert.deepEqual(query(8,31000),{recent_device_state:{},touch_windows_last_30s_in_app:{}});
});

test('应用、时间、历史和前序页面实际进入模型载荷，当前页后续内容不可见',()=>{
  const person=fixture(),jobs=[...requests([person])];
  const {input}=jobs[12],payload=prepare(input).payload;
  assert.equal(payload.context.apps.b,'b-name');
  assert.equal(payload.context.previous_completed_sessions.length,4);
  assert.equal(payload.trajectory.at(-1).time,new Date(person.blocks[1].sessions[0][1].t+8000).toISOString());
  assert.match(JSON.stringify(payload),/late12-0/);
  assert.match(JSON.stringify(payload),/prefix12/);
  assert.doesNotMatch(JSON.stringify(payload),/late12-1|late12-2|prefix13|person/);
  assert.doesNotMatch(JSON.stringify(jobs[13].input),/late12|prefix12/);
  assert.deepEqual(jobs[0].input[1].context.previous_completed_sessions,[]);
  const ui=person.blocks[1].sessions[0][1];
  const sig=contextSource.signature(ui);
  ui.ui.text=['完全不同的消息'];
  assert.equal(contextSource.signature(ui),sig);
  assert.notEqual([...requests([person])][12].key,jobs[12].key);
});

test('改变留出会话的实际下一前台和当前应用后续页面，不影响模型输入或预测',async()=>{
  const person=fixture(),jobs=[...requests([person])];
  const replies=new Map(jobs.map(({key},i)=>[key,{model:'fixture',ms:500,
    proposal:{task:i%2?'video_watch':'place_lookup',stage:'details',
      intent:i%2?'watch_video':'check_route',actions:[]}}]));
  const run=()=>replayPerson(person,replies,{source:contextSource});
  const before=await run();
  for(const s of person.blocks[1].sessions){
    s[1].previous.text=['future'];
    s[2].bundle='target-after-cutoff';
    s[2].app='z';
  }
  assert.deepEqual([...requests([person])],jobs);
  const after=await run();
  assert.deepEqual(after.map(r=>r.picks),before.map(r=>r.picks));
  assert.ok(compare(before).applied>0);
  replies.set(jobs[12].key,{key:jobs[12].key,rejected:'invalid_candidate'});
  const rejected=await run();
  assert.equal(rejected.length,before.length);
  const row=rejected.find(r=>r.reason==='rejected');
  assert.deepEqual(row.picks.adaptive,row.picks.prior);
  assert.equal(row.ready,false);
  await assert.rejects(replayPerson(person,new Map(),{source:contextSource}),/Missing frozen/);
});

test('冻结回复只存离散提案，拒绝同版本但时刻错误的快照',async()=>{
  const job=[...requests([fixture()])][0];
  const reply=async input=>({model:'deepseek-flash',output:assembleBase(prepare(input),{
    task:'place_lookup',stage:'details',intent:'check_route',actions:['k0'],goal:'private'})});
  const row=await capture(job,reply);
  assert.equal(row.proposal.task,'place_lookup');
  assert.doesNotMatch(JSON.stringify(row),/private|prefix|person|late0/);
  await assert.rejects(capture(job,async input=>{
    const r=await reply(input);
    r.output.as_of=input[0].available_at;
    return r;
  }));
});
