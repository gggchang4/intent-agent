import {appFeatures,appForecast,rankDestinations} from '../demo/app-forecast.mjs';
import {appVisits} from '../demo/app-visits.mjs';
import {sequenceEngine} from '../demo/sequence-engine.mjs';
import {metrics,pairedChanges} from './benchmark.mjs';

// Project raw events in order. Open the prediction once at first observation,
// including session ends, but score it only after a different app arrives.
export function* appSwitches(users,openUser) {
  for (const {user,events} of users) {
    const advance = openUser();
    let previous;
    for (const {app,t,s} of appVisits(events)) {
      const same = previous && previous.s === s;
      if (same) {
        const {from,context} = previous;
        const group = from === null ? 'start' : from === app ? 'returning' : 'third';
        yield {user,from,context,y:app,group};
      }
      const from = same ? previous.app : null;
      previous = {app,s,from,context:advance({app,t,s},from)};
    }
  }
}

function* transitions(train) {
  for (const {events} of train) {
    let previous;
    for (const visit of appVisits(events)) {
      if (previous?.s === visit.s) yield {key:previous.app,y:visit.app};
      previous = visit;
    }
  }
}

// The audit and the V6 report use the same sequence baseline, direct-return
// rule and full ranking. Keep enough candidates to exclude A before truncation.
export function v6Switches(train,users,{policy,local = true} = {}) {
  const prior = sequenceEngine('lsapp',transitions(train));
  const population = appFeatures(train), personal = local ? appForecast() : null;
  return appSwitches(users,() => {
    const base = prior.openUser(), full = population.openUser(), device = personal?.openUser();
    const counts = new Map();
    let input, mru = [];
    return (event,from) => {
      const {app} = event;
      if (from !== null) base.observe(input,app);
      input = {key:app,exclude:app};
      const sequence = base.predict(input).predictions;
      const direct = from === null ? sequence : [from,...sequence.filter(x => x !== from)].slice(0,3);
      const output = rankDestinations(full.advance(event),policy);
      mru = [app,...mru.filter(x => x !== app)];
      counts.set(app,(counts.get(app) ?? 0)+1);
      let frequency;
      for (const [id,n] of counts) {
        if (!output.recent_app_ids.includes(id) && n > (counts.get(frequency) ?? 0)) frequency = id;
      }
      return {sequence,direct,output,local:device?.advance(event),mru,frequency};
    };
  });
}

export function modeScores(rows,keys) {
  return Object.fromEntries(keys.map(key => {
    const {top1,top3,macro} = metrics(rows,key);
    return [key,{top1,top3,macro}];
  }));
}

export function rankingChange(rows,reference,mode,select = (row,key) => row[key]) {
  const pairs = rows.map(r => ({user:r.user,y:r.y,fixed:select(r,reference),adaptive:select(r,mode)}));
  const {gain,loss,changed} = metrics(pairs,'adaptive','fixed');
  return {gain,loss,changed,...pairedChanges(pairs)};
}
