import {forecastData} from './forecast-data.mjs';
import {v6Switches} from './forecast-replay.mjs';
import {appVisits} from '../demo/app-visits.mjs';

function ranking({destinations,outside}, from) {
  // Conditional ranking must filter before truncation. It does not know whether
  // the next observation will return to A. In a new session it is unchanged.
  const four = destinations.slice(0,4).map(x => x.app_id);
  return {top:four.slice(0,3), other:four.filter(x => x !== from).slice(0,3),
    outside:outside?.app_id};
}

function replay(train,users) {
  const catalog = new Set();
  for (const {events} of train) for (const event of appVisits(events)) catalog.add(event.app);
  const rows = [];
  for (const {user,y,from,group,context} of v6Switches(train,users)) {
    const {output,local,mru,sequence,direct} = context;
    if (y === output.current_app_id) throw Error('LSApp requires merged visits');
    rows.push({user,y,from,group,sequence,direct,inTrain:catalog.has(y),
      mruRank:mru.indexOf(y)+1, recent:output.recent_app_ids,
      full:ranking(output,from), local:ranking(local,from)});
  }
  return rows;
}

const count = (rows,predicate) => rows.filter(predicate).length;
const modes = {
  sequence:r => r.sequence, direct:r => r.direct, v6:r => r.full.top, conditional:r => r.full.other,
  local:r => r.local.top, localConditional:r => r.local.other
};

function scores(rows) {
  return Object.fromEntries(Object.entries(modes).map(([name,rank]) => [name,{
    top1:count(rows,r => rank(r)[0] === r.y),
    top3:count(rows,r => rank(r).includes(r.y))
  }]));
}

function segment(rows) {
  const rankA = rows.filter(r => r.from !== null);
  return {
    n:rows.length, users:new Set(rows.map(r => r.user)).size, modes:scores(rows),
    rankedAFirst:count(rankA,r => r.full.top[0] === r.from),
    rankedATop3:count(rankA,r => r.full.top.includes(r.from)),
    unseenPersonal:count(rows,r => !r.mruRank), unseenTrain:count(rows,r => !r.inTrain),
    outsideCatalog:count(rows,r => !r.inTrain && !r.mruRank),
    mru:{
      second:count(rows,r => r.mruRank === 2), third:count(rows,r => r.mruRank === 3),
      fourthToFifth:count(rows,r => r.mruRank >= 4 && r.mruRank <= 5),
      sixthToTenth:count(rows,r => r.mruRank >= 6 && r.mruRank <= 10),
      later:count(rows,r => r.mruRank > 10), unseen:count(rows,r => !r.mruRank)
    },
    v6vsSequence:{
      gain:count(rows,r => r.full.top[0] === r.y && r.sequence[0] !== r.y),
      loss:count(rows,r => r.full.top[0] !== r.y && r.sequence[0] === r.y)
    }
  };
}

// Count proposals on *all* prefixes with a predecessor, including returns.
// Only the fourth-ranked item can be new, and only when A occupies a top-3 slot.
function conditionalAudit(rows,key) {
  const before = r => r[key].top, after = r => r[key].other;
  const incremental = existing => {
    let added = 0, hits = 0;
    for (const r of rows) {
      const known = existing(r);
      for (const app of after(r)) {
        if (known.includes(app)) continue;
        added++;
        if (app === r.y) hits++;
      }
    }
    return {added,hits};
  };
  return {
    n:rows.length, hasAlternative:count(rows,r => after(r).length),
    rankedAFirst:count(rows,r => before(r)[0] === r.from),
    rankedATop3:count(rows,r => before(r).includes(r.from)),
    firstNovel:count(rows,r => after(r).length && !before(r).includes(after(r)[0])),
    replaceTop1:{
      gain:count(rows,r => after(r)[0] === r.y && before(r)[0] !== r.y),
      loss:count(rows,r => after(r)[0] !== r.y && before(r)[0] === r.y)
    },
    replaceTop3:{
      gain:count(rows,r => after(r).includes(r.y) && !before(r).includes(r.y)),
      loss:count(rows,r => !after(r).includes(r.y) && before(r).includes(r.y))
    },
    beyondTop3:incremental(before),
    beyondTop3Outside:incremental(r => [...before(r),r[key].outside]),
    beyondTop3OutsideRecent:incremental(r => [...before(r),r[key].outside,...r.recent])
  };
}

export function auditDestinations(train,users) {
  const ids = new Set();
  for (const {user} of [...train,...users]) {
    if (user == null || ids.has(user)) throw Error('Missing or duplicate user');
    ids.add(user);
  }
  const rows = replay(train,users);
  const group = kind => rows.filter(r => r.group === kind);
  const third = group('third'), nonReturn = segment(third), known = rows.filter(r => r.from !== null);
  return {
    all:segment(rows), nonReturn,
    first:segment(group('start')), returning:segment(group('returning')), third:nonReturn,
    thirdSeen:segment(third.filter(r => r.mruRank > 0)),
    conditional:{full:conditionalAudit(known,'full'),local:conditionalAudit(known,'local')}
  };
}

export function destinationAudit(split = 'dev') {
  const {train,users} = forecastData('lsapp',split);
  return {split,...auditDestinations(train,users)};
}

if (import.meta.main) {
  const split = process.argv.includes('--test') ? 'test' : 'dev';
  console.log(JSON.stringify(destinationAudit(split),null,2));
}
