import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempDisposableSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {apps} from './bridge.mjs';
import {records} from './hierarchy/audit.mjs';
import {withDevice} from './hierarchy/capture.mjs';
import {collectPairs} from './hierarchy/paired.mjs';
import {createMeasurement} from './hierarchy/measure.mjs';
import {runTools} from './hierarchy/tools.mjs';

const tabs=['闹钟','世界时钟','秒表','计时器'];
const button=(text,i)=>({text,ref:'fake:'+i,source:'ui_tree',clickable:true,bounds:[i,90,i+1,95]});
function clock(page){
  const node_id=['alarmWatch','worldCity','stopWatch','timer'][tabs.indexOf(page)];
  return {app:apps.clock,id:'fake',viewport:[100,100],elements:[{node_id},...tabs.map(button)]};
}
function calc(text){
  const elements=[{node_id:'id_global_exp',text}];
  for(const [i,key] of [...'0123456789.%'].entries()){
    const node=button(key,i);
    elements.push({...node,role:'Button',node_id:'keyCode_'+i},{role:'Text',text:key,bounds:node.bounds});
  }
  return {app:apps.calc,id:'fake',elements};
}

test('时钟和计算器的主测、复测保留顺序、编号、前缀和等待时间',async()=>{
  for(const [mode,validation,prefix,labels] of [
    ['clock',false,'hc',tabs.slice(1).concat('闹钟')],
    ['clock',true,'vc',['计时器','秒表','世界时钟','闹钟']],
    ['calc',false,'hn',[...'8.25']],['calc',true,'vn',[...'3.76']]
  ]){
    const isClock=mode==='clock',calls=[],seen=[];
    let view={app:apps.home};
    const d={observe:()=>view,act:a=>calls.push(a),close:()=>calls.push('close'),
      launch(app,delay){
        assert.deepEqual([app,delay],[mode,isClock?1150:1050]);
        return view=isClock?clock('闹钟'):calc('');
      }};
    await runTools(d,{
      done:()=>false,finish:()=>calls.push('finish'),
      measure(device,current,frames,{id,label},verify,wait){
        seen.push(label);
        assert.equal(id,prefix+'-'+seen.length);
        assert.equal(wait,isClock?650:380);
        assert.equal(frames.length,seen.length);
        assert.equal(frames.at(-1).action?.label,labels[seen.length-2]);
        assert(!verify(view));
        view=isClock?clock(label):calc(seen.join(''));
        return {after:view,actual:{label},verified:verify(view)};
      }
    },mode,validation);
    assert.deepEqual(seen,labels);
    assert.deepEqual(calls,['home','close','finish']);
  }
});

test('配对实验中断时仍恢复原页签、返回桌面、关闭连接',async()=>{
  let current={app:apps.home};
  const actions=[];
  const device={observe:()=>current,close:()=>actions.push('close'),
    act(type,args){
      actions.push(type);
      if(type==='launch_app')current=clock('计时器');
      if(type==='tap'){
        current=clock(tabs[Number(args.target.split(':').at(-1))]);
        if(current.elements[0].node_id==='worldCity')throw Error('模拟中断');
      }
      if(type==='home')assert.equal(current.elements[0].node_id,'timer');
    }};
  await assert.rejects(withDevice(device,d=>collectPairs(d,assert.fail)),/模拟中断/);
  assert.deepEqual(actions,['launch_app','tap','tap','home','close']);
});

test('关闭 HDC 失败也收尾异步预测',async()=>{
  let finished=false;
  await assert.rejects(withDevice({close(){throw Error('关闭失败')}},()=>{},()=>{finished=true}),/关闭失败/);
  assert(finished);
});

test('普通采集只在临时目录重建本地归档，预测先于点击，未核验重试一次',async t=>{
  t.mock.method(globalThis,'fetch',()=>{throw Error('禁止网络请求')});
  for(const validation of [false,true]){
    const dir=mkdtempDisposableSync(join(tmpdir(),'agent1-driver-'));
    t.after(()=>dir.remove());
    const root=pathToFileURL(dir.path+sep);
    const run=createMeasurement(validation,root);
    const r=records(validation?'validation/records/':'records/').find(r=>r.model==='local');
    const {id,scene,frames,actual:{label,target_id,region:entity}}=r;
    const read=path=>JSON.parse(readFileSync(new URL(path+'/'+id+'.json',root),'utf8'));
    const waits=[];
    const d={act(type){
      assert.equal(type,'tap');
      assert.equal(read('predictions').input_hash,r.input_hash);
      assert(!run.done(id));
      return {id:r.audit.receipt_id,execution_status:'succeeded'};
    },observe(ms){return waits.push(ms)===2}};
    const view={input:frames.at(-1).current_view,o:{stamp:performance.now(),elapsed:r.audit.tree_ms},
      nodes:{[target_id]:{ref:'fake'}}};
    const step=()=>run.measure(d,view,frames,{id,scene,label,entity,proof:r.audit.proof},Boolean);
    assert((await step()).verified);
    assert.deepEqual(waits,[800,1050]);
    assert(run.done(id));
    await assert.rejects(step(),assert.AssertionError);
    const saved=read('records');
    saved.predicted_at=r.predicted_at;
    saved.audit.tap_at=r.audit.tap_at;
    saved.audit.verified_at=r.audit.verified_at;
    assert.deepEqual(saved,r);
  }
});
