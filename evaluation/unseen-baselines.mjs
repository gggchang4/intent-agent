import {availablePrefix, eventTime} from '../demo/observation.mjs';
import {isCurrent} from '../replay/chain.mjs';

const text = value => typeof value === 'string' && value.trim().length > 0;
const viewOf = f => f?.current_view?.app_id === f?.context?.foreground_app_id ? f?.current_view : null;

// A tap belongs to the previous view. Never look up a reused target ID on the new page.
function operation(previous, action) {
  const view = viewOf(previous);
  if (!view || action?.app_id !== view.app_id || action.window !== view.window ||
      action.view !== view.id || !Object.hasOwn(view.targets ?? {},action.target_id)) return null;
  const target = view.targets[action.target_id];
  return target?.actions?.includes(action.type) ? target.operation : null;
}

// Field-specific character unigrams and bigrams, plus atomic action and operation codes.
function terms(steps, prefix) {
  const tf = new Map();
  const add = term => tf.set(term,(tf.get(term) ?? 0)+1);
  function grams(field,value) {
    if (!text(value)) return;
    const chars = [...value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')];
    chars.forEach((ch,j) => {
      add(field+':'+ch);
      if (j) add(field+':'+chars[j-1]+ch);
    });
  }
  for (const [i,[page,type,label,region]] of steps.entries()) {
    if (text(type)) add('type:'+type);
    const op = operation(prefix[i-1],prefix[i].action);
    if (text(op)) add('op:'+op);
    grams('page',page);
    grams('label',label);
    grams('region',region);
  }
  // The visible screen contributes sets of text and capabilities, never local IDs.
  const view = viewOf(prefix.at(-1));
  const controls = Object.values(view.targets ?? {}), entities = Object.values(view.entities ?? {});
  for (const op of new Set(controls.map(t => t.operation).filter(text))) add('visible-op:'+op);
  for (const label of new Set(controls.map(t => t.label ?? t.text))) grams('control',label);
  for (const type of new Set(entities.map(e => e.type))) grams('entity-type',type);
  for (const name of new Set(entities.flatMap(e => [e.name,e.branch,e.text,e.label]))) grams('entity',name);
  return tf;
}

function describe(frames, raw) {
  const prefix = availablePrefix(frames);
  if (!prefix) return null;
  const last = prefix.at(-1), view = viewOf(last);
  const app = last.context.foreground_app_id, user = last.context.user_ref;
  const from = prefix.findLast(f => f.context.foreground_app_id !== app)?.context.foreground_app_id;
  if (![last.session,user,from,app,view?.app_build].every(text) || last.context.explicit_action ||
      prefix.some(f => f.context.user_ref !== user || f.context.personalization === false)) return null;
  const steps = prefix.map(f => [viewOf(f)?.page,f.action?.type,f.action?.label,f.action?.region]);
  const task = raw?.current_task;
  const triple = [task?.task_type,task?.stage,raw?.user_intents?.[0]?.intent_type];
  const usable = raw && triple.every(text) && (!raw.observed || isCurrent(raw,last)) &&
    (!raw.as_of || raw.as_of === last.available_at) && (!task.app_id || task.app_id === app);
  return {
    path:JSON.stringify([user,from,app,view.app_build]), session:last.session,
    start:eventTime(prefix[0].event_at), seen:eventTime(last.available_at),
    current:app, page:view.page, exact:JSON.stringify(steps), tf:terms(steps,prefix),
    semantic:usable ? JSON.stringify(triple) : null
  };
}

const eligible = (row,query) => row.session !== query.session && row.seen < query.start;

function past(rows, query) {
  const sessions = new Map();
  for (const row of rows) {
    if (!eligible(row,query)) continue;
    const old = sessions.get(row.session);
    if (old === undefined) sessions.set(row.session,row);
    else if (old && (old.app !== row.app || old.exact !== row.exact)) sessions.set(row.session,null);
    else if (old && old.semantic !== row.semantic) sessions.set(row.session,{...old,semantic:null});
  }
  return [...sessions.values()].filter(Boolean);
}

// Fit document frequencies only on eligible history. Keep every tie at the fifth neighbor.
function nearest(rows, query) {
  const df = new Map();
  for (const row of rows) for (const term of row.tf.keys()) df.set(term,(df.get(term) ?? 0)+1);
  function vector(tf) {
    const weights = new Map();
    let squared = 0;
    for (const [term,count] of tf) {
      const idf = 1+Math.log((rows.length+1)/((df.get(term) ?? 0)+1));
      const value = (1+Math.log(count))*idf;
      weights.set(term,value);
      squared += value*value;
    }
    return {weights,squared};
  }
  const q = vector(query.tf);
  // The original rank() supplies at most one observation per session.
  // rankClosest() instead resolves competing visits after measuring similarity.
  const best = new Map();
  for (const {tf,app,session} of rows) {
    const v = vector(tf);
    let dot = 0;
    for (const [term,value] of v.weights) dot += value*(q.weights.get(term) ?? 0);
    if (!(dot > 0)) continue;
    const weight = dot*dot/(q.squared*v.squared);
    const prior = best.get(session);
    if (!prior || weight > prior.weight) best.set(session,{app,weight});
    else if (weight === prior.weight && app !== prior.app) prior.app = null;
  }
  const neighbors = [...best.values()].filter(r => r.app !== null);
  neighbors.sort((a,b) => b.weight-a.weight);
  const cutoff = neighbors[4]?.weight ?? 0;
  return neighbors.filter(r => r.weight >= cutoff);
}

function vote(pool, rows) {
  const scores = new Map();
  for (const {app,weight=1} of rows) scores.set(app,(scores.get(app) ?? 0)+weight);
  const ids = pool.toSorted((a,b) => (scores.get(b) ?? 0)-(scores.get(a) ?? 0));
  return {ids, matched:rows.length};
}

export function baselineIndex() {
  const paths = new Map();
  return {
    // The caller reveals an outcome only after its receipt is verified.
    observe(frames, raw, actualAppId) {
      const row = describe(frames,raw);
      if (!row || !text(actualAppId) || actualAppId === row.current) return;
      if (!paths.has(row.path)) paths.set(row.path,[]);
      paths.get(row.path).push({...row,app:actualAppId});
    },
    rankClosest(frames, pool) {
      const query = describe(frames,null);
      const rows = query ? (paths.get(query.path) ?? []).filter(r => eligible(r,query)) : [];
      return vote(pool,rows.length ? nearest(rows,query) : []);
    },
    rank(frames, raw, pool) {
      const query = describe(frames,raw);
      const rows = query ? past(paths.get(query.path) ?? [],query) : [];
      const match = field => vote(pool,rows.filter(r => text(query[field]) && r[field] === query[field]));
      return {
        page:match('page'), exact:match('exact'),
        nearest:vote(pool,rows.length ? nearest(rows,query) : []),
        semantic:match('semantic')
      };
    }
  };
}
