import assert from 'node:assert/strict';
import test from 'node:test';
import {prepare} from '../demo/engine.mjs';
import {withChoices} from '../demo/forecast/ranking/destination.mjs';
import {withPrior} from '../demo/forecast/ranking/prior.mjs';

const start=100_000;
const at=t=>new Date(t).toISOString();
function frames(...apps){
  return apps.map((app,i)=>({
    schema_version:1,session:'active',seq:i+1,revision:0,
    event_at:at(start+i*1000),available_at:at(start+i*1000),
    kind:'state_change',action:null,current_view:null,system_actions:[],
    context:{user_ref:'owner',foreground_app_id:app}
  }));
}
function history(...sessions){
  let t=0;
  return sessions.flatMap((apps,i)=>apps.split(' ').map(app=>({
    app,user_ref:'owner',s:'past'+i,t:++t*1000
  })));
}
const stats=p=>Object.fromEntries(p.app_choices.map(({id,stats})=>[id,stats.slice(1)]));

test('complete shuffled V8 pool with stable profiles and four significant digits',()=>{
  const installedApps=['A','B','C','C','D','E','F','home','system','locked'];
  const profiles={C:{name:'Maps',capabilities:['navigation','navigation']}};
  const ctx=prepare(frames('A','B'),[],{installedApps});
  const before=structuredClone(ctx);
  const p=withPrior(ctx,profiles);
  assert.equal(p.destination_mode,'llm_final');
  assert.equal(ctx.foreground.destinations.length,3);
  assert.equal(p.app_choices.length,5);
  assert.deepEqual(p.app_choices.map(({stats,...rest})=>rest),withChoices(ctx,profiles).app_choices);
  for(const {id,stats} of p.app_choices){
    const candidate=ctx.foregroundState.pool.find(c=>c.app_id===id);
    assert.equal(stats[0],Number(candidate.score.toPrecision(4)));
  }
  assert.deepEqual(p,withPrior(ctx,profiles));
  assert.deepEqual(ctx,before);
  assert.throws(()=>withPrior(ctx,{C:{capabilities:['invalid']}}),/Invalid app profile/);
});

test('only completed historical moves count, split at locks and session boundaries',()=>{
  const foregroundHistory=history('A B home B C B C B locked D B A B A B','C B removed','B D B');
  const prefix=frames('A','home','A','B','A','B','system_overlay','B');
  const ctx=prepare(prefix,[],{foregroundHistory,installedApps:['A','B','C','D','E']});
  const p=withPrior(ctx);
  assert.deepEqual(p.app_prior,{current:'B',previous:'A',departures:6,path_departures:2,
    returns:2,return_trials:5});
  assert.deepEqual(stats(p),{A:[3,2,1,1],C:[3,2,1,9],D:[2,1,0,5],E:[0,0,0,null]});
  assert.doesNotMatch(JSON.stringify(p),/removed|past0|owner/);
});

test('no previous app means no path, even with history or a locked prefix',()=>{
  const ctx=prepare(frames('A','screen_off','home','B'),[],{
    foregroundHistory:history('C B C','B A')
  });
  const p=withPrior(ctx);
  assert.deepEqual(p.app_prior,{current:'B',previous:null,departures:2,path_departures:null,
    returns:1,return_trials:1});
  assert.deepEqual(stats(p),{A:[1,1,null,1],C:[2,1,null,3]});
});

test('empty catalog and a desktop trigger never invent app choices',()=>{
  const empty=withPrior(prepare(frames('A','B'),[],{installedApps:[]}));
  assert.deepEqual(empty.app_choices,[]);
  const desktop=withPrior(prepare(frames('A','home'),[],{installedApps:['A','B']}));
  assert.deepEqual(desktop.app_choices,[]);
  assert.equal(desktop.app_prior.current,null);
});

test('earlier observations respect owner, availability, session and opt-out',()=>{
  const prefix=frames('A','B');
  prefix.at(-1).context.previous_completed_sessions=[['raw-private']];
  const foregroundHistory=[
    ...history('C B C'),
    {app:'other-user',user_ref:'other',s:'past',t:4000},
    {app:'same-session',user_ref:'owner',s:'active',t:5000},
    {app:'late',user_ref:'owner',s:'past',t:6000,available_at:at(start)},
    {app:'future',user_ref:'owner',s:'past',t:start+1000}
  ];
  const ctx=prepare(prefix,[],{foregroundHistory});
  const p=withPrior(ctx);
  assert.deepEqual(stats(p),{A:[0,0,0,1],C:[2,1,0,2]});
  assert.doesNotMatch(JSON.stringify(p),/raw-private|other-user|same-session|late|future/);
  assert.deepEqual(ctx.payload.context.previous_completed_sessions,[['raw-private']]);
  prefix[0].context.personalization=false;
  const off=withPrior(prepare(prefix,[],{foregroundHistory,installedApps:['A','B','C']}));
  assert.deepEqual(off.app_prior,{current:'B',previous:'A',departures:0,path_departures:0,
    returns:0,return_trials:0});
  assert.deepEqual(stats(off),{A:[0,0,0,1],C:[0,0,0,null]});
  assert.deepEqual(stats(withPrior(prepare(prefix,[],{prefixOnly:true}))),{A:[0,0,0,1]});
});
