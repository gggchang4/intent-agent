import test from 'node:test';
import assert from 'node:assert/strict';
import {samples} from './application-traces.mjs';

function person(learning,holdout,user='u'){
  let t=Date.UTC(2026,0,1);
  const visit=app=>({app,t:t+=1000,bundle:app+'-name',last:t+950,real:true,offset:1234});
  const block=records=>({sessions:records.map(ids=>ids.map(visit))});
  return {user,blocks:[block(learning),block(holdout)]};
}
const ids=events=>events.map(e=>e.app);
const screens=(v,label,delay=100)=>{
  v.ui={at:v.t+delay,page:'early-'+label,text:[],ids:[],labels:['分享'],buttons:[],selected:[]};
  v.previous={...v.ui,at:v.t+900,page:'late-'+label};
  v.device={recent_device_state:{battery:42}};
};

test('每次访问只取原始首帧，保留首应用、无树、末次无目标并隔离会话',()=>{
  const p=person([],[['home','a','home','a','b','a','home'],['b'],['home']]);
  screens(p.blocks[1].sessions[0][3],'second-a');
  const rows=[...samples([p])];
  assert.deepEqual(rows.map(r=>[r.from,r.app,r.y,r.viaHome]),[
    [null,'a','b',true],['a','b','a',false],['b','a',null,null],[null,'b',null,null]
  ]);
  const [a,b]=rows;
  assert.equal(a.hasUI,false);
  assert.equal(a.t,a.firstT);
  assert.equal(a.nextT-a.firstT,3000);
  assert.deepEqual(a.suffix,[]);
  assert.equal(a.until,950);
  assert.deepEqual(a.installedApps,['home','a']);
  assert.doesNotMatch(JSON.stringify(a.frames),/second-a/);
  assert.deepEqual(b.frames.map(f=>f.context.foreground_app_id),['home','a','home','a','b']);
  assert.match(JSON.stringify(b.frames),/late-second-a/);
  assert.deepEqual(rows.at(-1).installedApps,['b']);
});

test('控件和设备只在可用后进入模型，修改后续访问不改变任何前缀输入',()=>{
  const p=person([],[['a','home','b','c']]);
  const [a,,b,c]=p.blocks[1].sessions[0];
  screens(a,'previous');
  screens(b,'current');
  screens(c,'future');
  const current=()=>[...samples([p])][1];
  const row=current();
  assert.equal(row.t,row.firstT+100);
  assert.equal(row.until,850);
  for(const frames of [row.firstFrames,row.firstInput,row.frames,row.input]){
    assert.equal(frames.at(-1).context.apps.b,'b-name');
    assert.match(JSON.stringify(frames),/late-previous/);
    assert.doesNotMatch(JSON.stringify(frames),/previous_completed_sessions|late-current|future/);
  }
  for(const frames of [row.firstFrames,row.firstInput]){
    assert.equal(frames.at(-1).current_view,null);
    assert.doesNotMatch(JSON.stringify(frames),/early-current|battery/);
  }
  assert.match(JSON.stringify(row.input),/early-current/);
  assert.match(JSON.stringify(row.input),/battery/);
  assert.equal(Date.parse(row.firstInput.at(-1).available_at),b.t+b.offset);
  assert.equal(Date.parse(row.input.at(-1).available_at),b.ui.at+b.offset);
  assert.ok(!('user_ref' in row.input.at(-1).context));
  b.previous.page='later';
  c.app='new-app';
  c.bundle='new-name';
  assert.deepEqual(current(),{...row,y:'new-app'});
  screens(b,'instant',0);
  assert.equal(current().firstInput.at(-1).current_view.page,'early-instant');
});

test('历史只含已结束的学习会话，按独立会话计数，测试期间冻结且不同用户隔离',()=>{
  const p=person([['a','home','a','b','a','b','c'],['home'],['a','b','d']],
    [['a','b','e'],['a','b','f']]);
  const q=person([],[['z','a']],'other');
  const rows=[...samples([p,q])];
  assert.deepEqual(rows.filter(r=>r.app==='b').map(r=>r.n),[0,0,1,2,2]);
  assert.deepEqual(rows[0].rawHistory,[]);
  assert.deepEqual(ids(rows[0].suffix),['home','a','b']);
  const test=rows.filter(r=>!r.learn&&r.app==='a'&&r.user==='u');
  for(const row of test){
    assert.deepEqual(ids(row.rawHistory),['a','home','a','b','a','b','c','home','a','b','d']);
    assert.deepEqual(ids(row.history),['a','b','a','b','c','a','b','d']);
    assert.ok(row.history.every(e=>e.user_ref===row.user&&e.t<row.firstT&&e.s!==row.session));
    assert.deepEqual(row.installedApps,['a','home','b','c','d']);
    assert.equal(row.profiles.d.name,'d-name');
  }
  assert.deepEqual(rows.at(-1).rawHistory,[]);
  assert.deepEqual(rows.at(-1).installedApps,['z','a']);
});

test('目录保留当前会话 32 帧窗口前已观察的应用，原始桌面会话参与划分',()=>{
  const p=person([],[['home'],['home'],['a'],['b'],Array.from({length:34},(_,i)=>String(i))]);
  p.blocks.shift();
  const rows=[...samples([p])];
  assert.equal(rows[0].learn,true);
  assert.equal(rows[1].learn,false);
  const last=rows.at(-1);
  assert.equal(last.frames.length,32);
  assert.ok(last.installedApps.includes('0'));
  assert.ok(!last.installedApps.includes('b'));
  assert.ok(!Object.hasOwn(last.input.at(-1).context.apps,'0'));
});
