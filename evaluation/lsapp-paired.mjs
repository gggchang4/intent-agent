// node evaluation/lsapp-paired.mjs <pre-migration archive root>
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {isApp,openingClock} from '../demo/app-visits.mjs';
import {destinationPolicy} from '../demo/app-forecast.mjs';
import {pathForecast,pathPolicy} from '../demo/path-forecast.mjs';
import {verifyFit as refitDestinations} from './app-forecast.mjs';
import {verifyFit as refitPaths} from './path-forecast.mjs';
import {evaluateSwitchTime} from './switch-time.mjs';
import {forecastData} from './forecast-data.mjs';
import {frozenDemo,frozenManifest} from './frozen-apps.mjs';
import {metrics,pairedChanges} from './benchmark.mjs';

function scores(rows){
  const n=rows.length,rate=hits=>n?Number((100*hits/n).toFixed(5)):null;
  const summary=({top1,top3})=>({top1,top3,hit1_pct:rate(top1),hit3_pct:rate(top3)});
  const fixed=metrics(rows,'fixed','fixed'),adaptive=metrics(rows,'adaptive','fixed');
  const {gain,loss,changed}=adaptive;
  const previous=rows.filter(r=>r.from===r.y).length;
  return {n,users:new Set(rows.map(r=>r.user)).size,
    previous:{top1:previous,hit1_pct:rate(previous)},frozen:summary(fixed),retrained:summary(adaptive),
    paired:{gain,loss,changed,delta_pp:rate(gain-loss),...pairedChanges(rows),
      hit3_delta_pp:rate(adaptive.top3-fixed.top3)}};
}

// The old model sees the original stream. Strip non-apps from the complete
// ranking only after prediction, and check candidate parity before truncating.
export function compareApps(users,oldModel,newModel){
  const rows=[];
  let visits=0,missing=0,empty=0;
  for(const {user,events} of users){
    const old=oldModel.openUser(),current=newModel.openUser(),opening=openingClock();
    let previous;
    for(const {app,t,s} of events){
      const event={app,t,s},visit=opening(event);
      if(visit?.from!=null){
        assert.equal(previous.app,visit.from);
        const {catalog,from,fixed,adaptive}=previous;
        rows.push({user,y:app,from,fixed,adaptive});
        missing+=!catalog.has(app);
        empty+=!catalog.size;
      }
      const before=old.advance(event),after=current.advance(event);
      if(!visit)continue;
      visits++;
      const fixed=before.destinations.map(c=>c.app_id).filter(id=>id!==app&&isApp(id));
      const adaptive=after.destinations.map(c=>c.app_id);
      const catalog=new Set(adaptive);
      assert.equal(catalog.size,adaptive.length);
      assert.deepEqual(catalog,new Set(fixed));
      previous={app,from:visit.from,catalog,fixed:fixed.slice(0,3),adaptive:adaptive.slice(0,3)};
    }
  }
  return {visits,no_target:visits-rows.length,out_of_pool:missing,empty_pool:empty,
    overall:scores(rows),first:scores(rows.filter(r=>r.from===null)),
    returning:scores(rows.filter(r=>r.from===r.y)),
    non_return:scores(rows.filter(r=>r.from!==null&&r.from!==r.y))};
}

export async function report(root){
  const old=await frozenDemo(root,'path-forecast.mjs');
  const oldHead=await frozenDemo(root,'app-forecast.mjs');
  // Both refits assert agreement with the exported production policies. They
  // decode only training/development traces before the held-out set is opened.
  const refit={destination:refitDestinations(),path:refitPaths(),
    same_destination_policy:isDeepStrictEqual(destinationPolicy,oldHead.destinationPolicy),
    same_path_policy:isDeepStrictEqual(pathPolicy,old.pathPolicy)};
  const {users:dev}=forecastData('lsapp','dev');
  const {sourceHash,train,users:test}=forecastData('lsapp','test');
  const timing=evaluateSwitchTime({train,dev,test},{agesMs:[0]});
  const replay=population=>compareApps(test,old.pathForecast(population),pathForecast(population));
  const local=replay([]),population=replay(train);
  for(const result of [local,population])assert.equal(result.overall.n,timing.test[0].n);
  return {dataset:'LSApp',sourceHash,frozenManifest,users:{train:train.length,dev:dev.length,test:test.length},
    refit,timing:{train:timing.train,test:timing.test[0],personal:timing.personal.test},
    local,population,home_route:null,semantic_fusion:null,
    limitations:'The 87 LSApp app names contain no explicit desktop or overlay state. No GUI, intent or task proposals.'};
}

if(import.meta.main){
  if(process.argv.length!==3)throw Error('Expected a pre-migration archive root');
  console.log(JSON.stringify(await report(process.argv[2]),null,2));
}
