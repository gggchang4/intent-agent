import test from 'node:test';
import assert from 'node:assert/strict';
import {samples,request} from './dependency-traces.mjs';
import {fit,score,describe} from './dependency-experiment.mjs';
import {controlled,controlledReport} from './dependency-counterfactual.mjs';
import {requests} from './dependency-capture.mjs';
import {legacy} from './dependency.mjs';

const fixture=()=>{
  const visit=(app,t)=>({app,t,real:true,offset:0,last:t+6800,bundle:'bundle-'+app,
    ui:{at:t+200,page:app,labels:[],ids:[],text:['prefix'],selected:[],buttons:[]},
    previous:{at:t+6500,page:app,text:['later'],labels:[],selected:[]}});
  const part=first=>({sessions:[0,1,2].map(k=>['a','b',k?'c':'home'].map((app,i)=>
    visit(app,Date.UTC(2026,0,1)+(first+k)*50000+i*10000)))});
  return [{user:'u',blocks:[part(0),part(3)]}];
};

test('held-out outcomes and future views cannot influence model requests, pools, or coefficients',()=>{
  const people=fixture();
  const before=[...samples(people)].filter(r=>r.y);
  for(const s of people[0].blocks[1].sessions){
    if(s[2].app==='home')continue;
    s[2].app='app-z';
    s[2].bundle='a-future-name';
    s[1].previous.text=['post-cutoff'];
  }
  const after=[...samples(people)].filter(r=>r.y);
  assert.notEqual(before.at(-1).y,after.at(-1).y);
  assert.deepEqual(requests(before),requests(after));
  const prefix=request(before.at(-1),false,true),directory=request(before.at(-1));
  assert.deepEqual(prefix.app_choices.map(r=>r.id),['a']);
  assert.deepEqual(directory.app_choices.map(r=>r.id).sort(),['a','c']);
  assert.doesNotMatch(JSON.stringify(prefix),/previous_completed_sessions|bundle-c|user_ref/);
  assert.throws(()=>fit(before.filter(r=>!r.learn)),/Held-out/);
});

test('legacy comparison filters the complete ranking before truncating, empty picks count as misses',()=>{
  const pool=['b','c','d'].map(app_id=>({app_id,score:1/3}));
  const engine={foregroundState:()=>({pool:[{app_id:'home'},pool[0],{app_id:'a'},...pool.slice(1)]})};
  const old=legacy({app:'a'},[],engine,pool);
  assert.deepEqual(old,['b','c','d']);
  const d={reason:'valid',order:['d'],target:'d',need:'handoff',cue:'control',route:'via_home'};
  const row={user:'u',session:'s',pool,from:'b',d,old,y:'d'};
  const weights=fit([{...row,learn:true}]);
  const policy={joint:{weights},roles:{weights:[0]}};
  const result=describe([score(row,policy),score({...row,from:null,old:[],pool:[],d:{order:[]}},policy)]);
  assert.equal(result.all.methods.old.top3,1);
  assert.equal(result.all.nonReturn,1);
  assert.equal(result.all.semantic.gain,1);
  assert.equal(result.all.methods.full.hit1,50);
  assert.equal(result.grounded,1);
  assert.equal(result.disagree,1);
  const alternative=score({...row,d:{reason:'abstained',order:[]}},policy);
  assert.deepEqual(alternative.picks.sourceControl,score(row,policy).picks.sourceControl);
});

test('counterfactual variants have fixed candidates, timestamps and current page, independent of plan',async()=>{
  for(const group of Map.groupBy(controlled(),r=>r.pair).values()){
    assert.equal(group.length,3);
    for(const item of group){
      assert.deepEqual(item.p.app_choices,group[0].p.app_choices);
      assert.deepEqual(item.p.current_view,group[0].p.current_view);
      assert.deepEqual(item.p.trajectory[1],group[0].p.trajectory[1]);
      assert.ok(item.p.app_choices.some(a=>a.id===item.expected));
    }
  }
  assert.equal((await controlledReport()).n,27);
});
