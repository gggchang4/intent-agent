import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {traces} from './application-traces.mjs';
import {buildSignals} from './ablation-signals.mjs';

// Synthetic monotonic recording. The answer and the post-cutoff tree may change independently.
function fixture(t){
  const tmp=mkdtempDisposableSync(join(tmpdir(),'agent-observation-'));
  t.after(()=>tmp.remove());
  const dir=join(tmp.path,'first','record');
  mkdirSync(dir,{recursive:true});
  const log=(name,rows)=>writeFileSync(join(dir,name+'.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n'));
  const json=(name,obj)=>writeFileSync(join(dir,name+'.json'),JSON.stringify(obj));
  json('session',{phone_status:{start_epoch_ms:Date.UTC(2026,0),start_uptime_ms:100}});
  log('foreground_samples',[
    [0,'X'],[70,null],[100,'A'],[300,'home'],[320,'B'],[480,'C'],[500,'C']
  ].map(([elapsed_ms,bundle])=>({elapsed_ms,bundle,state:bundle==='home'?'home':bundle?'app':'locked'})));
  const screen=(i,bundleName,text)=>json('ui'+i,[{_omitted:3,attributes:{
    focused:'true',bundleName,text,bounds:'[0,0][300,600]',clickable:'true'}}]);
  log('page_observations',[
    [40,'X','签到'],[120,'A','商品'],[210,'A','订单'],[350,'B','快递'],[420,'B','地址'],[490,'C','路线']
  ].map(([end,bundle,text],i)=>{
    screen(i,bundle,text);
    return {layout:'ui'+i+'.json',exit_code:0,start_elapsed_ms:end-10,end_elapsed_ms:end};
  }));
  log('touch_windows',[
    [25,42,'longClick'],[170,178,'swipe'],[310,333,'click'],[325,350,'click'],
    [341,354,'longClick'],[321,349,'private-text']
  ].map(([start,end,type])=>({start_elapsed_ms:start,end_elapsed_ms:end,has_touch:true,touch_types:[type]})));
  const state=(at,span,key,data)=>({device_uptime_ms:at+100,cycle_span_ms:span,sources:{
    [key]:{returncode:0,start_uptime_ms:at+100,end_uptime_ms:at+110,data}
  }});
  log('context_samples',[
    state(30,30,'camera',{clients:[{}]}),state(150,100,'avsession',{sessions:[{bundle:'private-app'}]}),
    state(290,60,'telephony',{HasCall:1}),state(341,40,'camera',{clients:[{}]})
  ]);
  const rows=traces(tmp.path).filter(r=>!r.learn&&r.y);
  return {root:tmp.path,rows,screen};
}

test('来源、当前树与闭合触摸窗分开，截点前尚未结束的设备采样整轮不可见',t=>{
  const {root,rows,screen}=fixture(t);
  assert.equal(rows.length,2);
  const before=structuredClone(rows);
  const result=buildSignals(root,rows);
  assert.deepEqual(rows,before);
  assert.deepEqual(result[0].entry,{});
  const source={app:rows[1].from,last:{visible:['订单']},earlier:{visible:['商品']}};
  assert.deepEqual(result[1],{
    entry:{source,touch30s:{prior:{swipe:1}},device:{mediaSession:true}},
    view:{source,touch30s:{prior:{swipe:1},current:{click:1}},device:{mediaSession:true,call:true},
      current:{regions:[{zone:'middle',tap:['快递']}]}}
  });
  assert.doesNotMatch(JSON.stringify(result),/private|地址|路线|longClick|camera/);
  screen(4,'B','支付');
  const altered=rows.map(r=>({...r,y:'unexpected',viaHome:!r.viaHome,suffix:[],nextT:0}));
  assert.deepEqual(buildSignals(root,altered.reverse()),result.toReversed());
});

test('不同用户、会话、时间和树不能替换本次观测，缺树沿用首采',t=>{
  const {root,rows}=fixture(t);
  const row=rows[1];
  for(const patch of [{user:'someone'},{session:'other'},{firstT:0},{t:row.t+1}])
    assert.throws(()=>buildSignals(root,[{...row,...patch}]));
  const [missing]=buildSignals(root,[{...row,frames:row.firstFrames,t:row.firstT}]);
  assert.deepEqual(missing.view,missing.entry);
  assert.equal(missing.view.current,undefined);
});
