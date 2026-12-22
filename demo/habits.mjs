import { constrained } from './requests.mjs';
import { category } from './capabilities.mjs';
import { recordKey as hash } from './identity.mjs';
import { availablePrefix, eventTime as time } from './observation.mjs';

const maxAge = 30 * 24 * 60 * 60 * 1000;
const text = value => typeof value === 'string' && value.trim().length > 0;

// 当前动作优先。仅保留场景特征，不将查询词、地点或会话内容写入记忆。
function scope(frames, asOfLimit, state) {
  const prefix = availablePrefix(frames, asOfLimit);
  if (!prefix) return null;
  const last = prefix.at(-1), ctx = last.context, v = last.current_view;
  const asOf = time(last.available_at);
  if (!Number.isFinite(asOf) || !text(ctx?.user_ref) || !text(last.session) ||
      ![v?.app_id,v?.app_build,v?.page,v?.window,v?.id].every(text) ||
      v.app_id !== ctx.foreground_app_id || !v.entities || !v.targets) return null;
  if (constrained(prefix) || prefix.some(f=>f.context?.personalization === false ||
      (f.context?.user_ref != null && f.context.user_ref !== ctx.user_ref))) return null;

  const owner = hash(ctx.user_ref);
  const path = prefix.filter(f=>f.action).slice(-3).map(({action:a})=>{
    const control = Object.values(v.targets).some(t=>t.label===a.label);
    const dynamic = a.type === 'edit' || (a.label === a.region && !control);
    return [a.app_id,a.type,dynamic?null:a.label,!!a.conversation_ref];
  });
  const scene = hash(owner,v.app_id,v.app_build,v.page,ctx.location_type,ctx.time_slot,path);
  const session = hash(owner,last.session);
  const unique = new Map();
  for (const [id,t] of Object.entries(v.targets)) {
    const type = v.entities[t.entity_ref]?.type;
    if (!t.actions?.includes('tap') || ![type,t.operation,t.label].every(text)) continue;
    const key = hash(scene,type,t.operation,t.label,...(t.behavior ? [category(t)] : []));
    // 同一语义控件对应多个对象时，不按位置或旧的控件 ID 猜测。
    unique.set(key,unique.has(key) ? null : id);
  }
  const choices = new Map([...unique].filter(([,id])=>id));
  const offered = [...new Set(Object.values(v.targets)
    .filter(t => t.actions.includes('tap')).map(category))].sort();
  // Coarse transfer has no button, label, identifier or query. It is never used
  // to retrieve an exact control or to infer a goal.
  const steps = prefix.filter(f => f.action).slice(-3).map(({action:a}) =>
    [a.type, a.app_id === v.app_id, !!a.conversation_ref]);
  const legacy = hash(owner,'behavior-v1',steps,offered);
  // Do not require an identical toolbar. Compare the active episode and the
  // role of its objects, then count opportunities for each behavior separately.
  const progress = state?.active?.evidence.flatMap(n => {
    const {event, hit} = state.facts.get(n);
    return event.kind === 'state_change' ? [] : [[event.kind, category(hit?.control), event.app_id === v.app_id,
      !!event.acted, !!event.shown, !!event.acted && event.acted === event.shown, !!event.conversation_ref]];
  }).slice(-3);
  const pattern = progress?.length ? hash(owner,'behavior-v2',progress,!!state.progress.suspended.length) : legacy;
  return {owner,session,scene,asOf,v,choices,offered,pattern,legacy,provider:hash(owner,v.app_id)};
}

function receiptInOrder(row, observed, verified) {
  if (!(observed < verified)) return false;
  if (!Object.hasOwn(row,'tap_at')) return true; // 旧回执只有后验时间。
  const tap = time(row.tap_at);
  if (!(observed < tap && tap < verified)) return false;
  // Date.parse 会把不存在的月底日期顺延到下月。
  const day = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.exec(row.tap_at)?.[1];
  return !!day && new Date(day).toISOString().startsWith(day);
}

// 只在实际点击及其后置条件核验完成后调用。actual 与预测前的同一窗口、版本和控件绑定。
export function learnHabit(frames, actual, meta, {asOf, state} = {}) {
  if (meta?.verified !== true || !text(meta.receipt_id) || actual?.type !== 'tap') return null;
  const s = scope(frames,asOf,state);
  if (!s || !receiptInOrder(meta,s.asOf,time(meta.verified_at))) return null;
  const {owner,session,scene,v,choices} = s;
  if (actual.app_id !== v.app_id || actual.window !== v.window || actual.view !== v.id ||
      !text(actual.target_id) || !Object.hasOwn(v.targets,actual.target_id)) return null;
  const target = v.targets[actual.target_id], item = v.entities[target.entity_ref];
  if (!target.actions.includes('tap') || (actual.label != null && actual.label !== target.label) ||
      (actual.operation != null && actual.operation !== target.operation) ||
      (actual.region != null && ![item?.name,[item?.name,item?.branch].filter(Boolean).join('·')].includes(actual.region))) return null;
  if (!choices.size) return null;
  // 无法唯一定位的点击仍是其他按钮的一次未选中机会。
  const selected = [...choices].find(([,id])=>id===actual.target_id)?.[0] ?? null;
  return {source:'verified_habit',owner,session,scene,observed_at:new Date(s.asOf).toISOString(),verified_at:meta.verified_at,
    receipt:hash(owner,meta.receipt_id),offered:[...choices.keys()],selected,
    behavior:{offered:s.offered,selected:category(target),pattern:s.pattern,provider:s.provider}};
}

// 每个可见动作单独计分。重复回执不增票，同一会话最多贡献一票。
export function eligibleHistory(ctx, history, { behaviorOnly = false } = {}) {
  if (!ctx?.v || !Array.isArray(history) || !Array.isArray(ctx.options)) return null;
  const s = scope(ctx.prefix,undefined,ctx.state);
  if (!s || s.v.id !== ctx.v.id || s.v.window !== ctx.v.window || s.v.app_id !== ctx.v.app_id) return null;
  const records = [], receipts = new Map();
  for (const row of history) {
    if (row?.source !== 'verified_habit' || row.owner !== s.owner ||
        (behaviorOnly ? ![s.pattern,s.legacy].includes(row.behavior?.pattern) : row.scene !== s.scene) ||
        !text(row.session) || row.session === s.session || !text(row.receipt) ||
        !Array.isArray(row.offered) || (row.selected !== null && !row.offered.includes(row.selected))) continue;
    // 按机会发生时间计算时效，延迟核验不让旧习惯重新变新。
    const at = time(row.observed_at), verified = time(row.verified_at);
    if (!receiptInOrder(row,at,verified) || !(verified < s.asOf && s.asOf - at <= maxAge)) continue;
    const prev = receipts.get(row.receipt);
    if (prev) {
      if (prev.session !== row.session || prev.selected !== row.selected ||
          prev.behavior?.selected !== row.behavior?.selected || prev.scene !== row.scene) return null;
      continue;
    }
    receipts.set(row.receipt,row);
    records.push({...row,at});
  }
  return {s,records};
}
function evidence(ctx,history){
  const valid=eligibleHistory(ctx,history);
  if(!valid)return null;
  const {s,records}=valid;
  const hits = [];
  for (const [key,id] of s.choices) {
    const option = ctx.options.find(o=>o.type==='tap' && o.target_id===id);
    if (!option) continue;
    const sessions = new Map();
    for (const r of records) {
      if (!r.offered.includes(key)) continue;
      const vote = sessions.get(r.session);
      sessions.set(r.session,{at:Math.max(vote?.at ?? 0,r.at),yes:r.selected===key && (vote?.yes ?? true)});
    }
    const votes = [...sessions.values()].sort((a,b)=>b.at-a.at || Number(a.yes)-Number(b.yes));
    const support = votes.filter(v=>v.yes).length, total = votes.length;
    if (!support) continue;
    const hit={key:option.key,operation:option.operation,label:option.label,support,total,
      id:'habit_'+hash(ctx.last.session,ctx.last.seq,ctx.last.revision,option.key),source:'personal_L3'};
    const stable=support>=3 && support/total>=0.75 && votes.slice(0,2).some(v=>v.yes);
    hits.push({hit,stable,votes});
  }
  return hits;
}

// 对同一场景按可选机会衰减。历史比例只用于排序，不代表预测的校准概率。
export function recentChoices(ctx, history){
  const candidates=(evidence(ctx,history)??[]).map(({hit,stable,votes})=>{
    let weight=0,chosen=0;
    for(const [i,vote] of votes.entries()){
      const w=0.7**i;
      weight+=w;
      if(vote.yes)chosen+=w;
    }
    const recent=chosen/weight;
    const streak=votes.length>=2 && votes[0].yes && votes[1].yes &&
      votes[0].at>votes[1].at && votes[1].at>Date.parse(ctx.last.available_at)-7*86400000;
    return {hit:{...hit,recent_share:Number(recent.toFixed(4))},stable,
      eligible:hit.support>=3 && ((stable && recent>=0.50) || (streak && recent>=0.55)),
      recent};
  }).sort((a,b)=>b.recent-a.recent||b.hit.support-a.hit.support);
  const leaders=candidates.filter(c=>c.eligible);
  const leader=leaders.length===1 && candidates[0]===leaders[0] &&
    (!candidates[1] || leaders[0].recent-candidates[1].recent>=0.10) ? leaders[0] : null;
  return {leader,candidates};
}
