import {fusionPolicy} from '../demo/semantic-fusion.mjs';
import {validObservation} from '../demo/recognizer.mjs';
import {forecastData} from './forecast-data.mjs';

const historyLimit = 4096, days = 30;
const ageLimit = days * 86400000;
const min = fusionPolicy.min;
const bins = ['first','unseen','sparse','supported','diverse','contrast'];
const counter = () => Object.fromEntries(bins.map(k => [k,{n:0,users:0}]));

// Like foregroundState, freeze the previous sessions at the first event of
// this session. A historical A → B → C carries its path on C, so the cutoff
// applies to C even when A or B predates the retained foreground log.
function priorSessions(indices, events, start) {
  const cutoff = events[start].t - ageLimit;
  const sessions = new Map();
  for (let j = indices.length-1; j >= 0; j--) {
    const i = indices[j], e = events[i];
    if (i < start-historyLimit || e.t < cutoff) break;
    if (i >= start) continue;
    if (!sessions.has(e.s)) sessions.set(e.s,new Set());
    sessions.get(e.s).add(e.app);
  }
  return [...sessions.values()];
}

// No invented semantic groups. At most one vote per session. With partial
// logging, a conflicted session might retain any ONE of its observed exits.
function classify(choices, count) {
  if (!choices.length) return count('unseen');
  if (choices.length < 2*min) return count('sparse');
  count('supported');
  const possible = new Map(), forced = new Map();
  for (const exits of choices) {
    for (const app of exits) {
      possible.set(app,(possible.get(app) ?? 0)+1);
      if (exits.size === 1) forced.set(app,(forced.get(app) ?? 0)+1);
    }
  }
  if (possible.size < 2) return;
  count('diverse');
  // A ≥65% majority among ≥3 needs ≥2 supporters. A ≥0.5 advantage
  // requires at least half the control group to go somewhere else.
  for (const [app,n] of possible) {
    if (n >= Math.ceil(.65*min) && choices.length-(forced.get(app) ?? 0) >= Math.ceil(fusionPolicy.lift*min))
      return count('contrast');
  }
}

export function pathReach(users) {
  const complete = counter(), optimistic = counter(), seen = new Set();
  let n = 0, scored = 0;
  for (const {user,events} of users) {
    if (user == null || seen.has(user)) throw Error('Missing or duplicate LSApp user');
    seen.add(user);
    const paths = new Map(), visited = new Set(), sessions = new Set();
    const tally = bucket => key => {
      const bin = bucket[key];
      bin.n++;
      if (!visited.has(bin)) bin.users++;
      visited.add(bin);
    };
    const full = tally(complete), upper = tally(optimistic);
    let start = 0;
    for (let i = 0; i < events.length; i++) {
      const e = events[i], prev = events[i-1];
      if (!validObservation(e) || (prev && e.t <= prev.t)) throw Error('Invalid LSApp chronology');
      if (!prev || prev.s !== e.s) {
        if (sessions.has(e.s)) throw Error('Repeated LSApp session');
        sessions.add(e.s);
        start = i;
        continue;
      }
      if (e.app === prev.app) throw Error('LSApp must contain distinct consecutive visits');
      n++;
      if (i === start+1) {
        full('first');
        upper('first');
        continue;
      }
      const path = JSON.stringify([events[i-2].app,prev.app]);
      if (!paths.has(path)) paths.set(path,[]);
      const indices = paths.get(path);
      const choices = priorSessions(indices,events,start);
      classify(choices.filter(exits => exits.size === 1),full);
      classify(choices,upper);
      indices.push(i);
    }
    if (visited.size) scored++;
  }
  return {n,users:scored,historyLimit,days,minPerGroup:min,complete,optimistic};
}

export function reachReport() {
  const {users,sourceHash} = forecastData('lsapp','test');
  return {dataset:'lsapp',split:'test',sourceHash,...pathReach(users)};
}

if (import.meta.main) console.log(JSON.stringify(reachReport(),null,2));
