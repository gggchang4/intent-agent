import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {population,userSequence,fixedApplicable} from '../demo/sequence.mjs';

export const datasets={
  fingertip:['FingerTip-20K','下一条意图类别', '已完成记录的意图已知，只预测下一条采样记录。'],
  act2:['Act2Intention · RR','下一条事件类别','使用 RR 的 ID 用户建立先验和开发，OOD 用户全部留出。'],
  androidintent:['AndroidIntent','同一任务的下一步操作','包含等待与结束。与 FingerTip 共用用户划分。'],
  lsapp:['LSApp','会话内下一款不同应用','只在存在切换时评目标应用，连续重复打开已合并。'],
  task:['Mobile Task','当前任务是否切换','输入为应用是否相同及间隔。任务编号产生的切换标签在计分后才用于更新。']
};
export const hash=x=>createHash('sha256').update(x).digest('hex');
export const read=id=>readFileSync(new URL('./cache/'+id+'.jsonl',import.meta.url),'utf8').trim().split('\n').map(JSON.parse);
export function assign(id,rows){
  const ids=rows.filter(x=>x.split!=='ood').map(x=>x.user).sort((a,b)=>hash('agent1/'+a).localeCompare(hash('agent1/'+b)));
  const train=Math.round(ids.length*(id==='act2' ? 0.75 : 0.6));
  const devEnd=id==='act2'?ids.length:Math.round(ids.length*.8);
  const plans=new Map(ids.map((u,i)=>[u,i<train?'train':i<devEnd?'dev':'test']));
  for(const x of rows)if(x.split==='ood')plans.set(x.user,'test');
  if(plans.size!==rows.length)throw Error(id+' duplicate user');
  return plans;
}
export function divide(id,rows){
  const plan=id==='androidintent'?assign('fingertip',read('fingertip')):assign(id,rows);
  const groups={train:[],dev:[],test:[]};
  for(const row of rows)groups[plan.get(row.user)].push(row);
  return groups;
}
// Target IDs and future timestamps never enter the proposal call. Boundary detection
// is the only current-event task, so it can see both observed apps and their time gap.
export function* pairs(id,events){
  for(let i=1;i<events.length;i++){
    const a=events[i-1],b=events[i];
    if(a.s!==b.s)continue;
    if(b.t<a.t || b.t===a.t && id!=='androidintent')throw Error('ambiguous order: '+id);
    if(id==='task'){
      const gap=b.t-a.t;
      yield {key:[a.app===b.app,gap<60000?'short':gap<=300000?'mid':'long'].join('/'),y:a.y===b.y?'continue':'new'};
    }else{
      if(id==='lsapp' && a.y===b.y)throw Error('expected merged app runs');
      yield {key:a.y,exclude:id==='lsapp'?a.y:undefined,y:b.y,session:a.s};
    }
  }
}
export function replay(id,train,users,{previousSessionsOnly=false}={}) {
  const prior=population((function*(){for(const u of train)yield* pairs(id,u.events)})());
  const samples=[];
  for(const {user,events} of users){
    const stream=userSequence(prior);
    let last;
    const pending=[];
    for(const {y,session,...input} of pairs(id,events)){
      if(previousSessionsOnly && session!==last){
        for(const [query,label] of pending)stream.observe(query,label);
        pending.length=0;
      }
      const proposal=stream.propose(input);
      samples.push({user,y,...proposal});
      if(previousSessionsOnly)pending.push([input,y]);
      else stream.observe(input,y);
      last=session;
    }
  }
  return samples;
}
export function batches(split){
  return Object.entries(datasets).map(([id,[title,target,note]])=>{
    const rows=read(id),groups=divide(id,rows);
    const splitUsers=Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length]));
    const splitHash=hash(JSON.stringify(Object.entries(groups).map(([k,v])=>[k,v.map(u=>u.user).sort()])));
    const samples=replay(id,groups.train,groups[split]);
    return {id,title,target,note,split:splitUsers,splitHash,samples};
  });
}

export function comparisons(samples,adaptive){
  return samples.map(({user,y,base,personal,evidence:e})=>({
    user,y,base,fixed:e&&fixedApplicable(e)?personal:base,always:personal,
    adaptive:e&&adaptive(e)?personal:base
  }));
}

export const scored = (events, i) => i + 1 < events.length && events[i].s === events[i + 1].s;

// Paired cluster bootstrap. Draw whole users so neighboring events stay together.
export function pairedChanges(rows, reference = 'fixed') {
  const users = new Map();
  for (const row of rows) {
    if (!users.has(row.user)) users.set(row.user, {delta:0, n:0});
    const group = users.get(row.user);
    group.delta += Number(row.adaptive[0] === row.y) - Number(row[reference][0] === row.y);
    group.n++;
  }
  const groups = [...users.values()];
  return {
    ci: bootstrapInterval(groups),
    up: groups.filter(g => g.delta > 0).length,
    down: groups.filter(g => g.delta < 0).length
  };
}

function bootstrapInterval(groups) {
  if (groups.length < 2) return null;
  let seed = 20261216;
  const draws = [];
  const samples = 5000;
  for (let s = 0; s < samples; s++) {
    let diff = 0, n = 0;
    for (let i = 0; i < groups.length; i++) {
      seed = (Math.imul(1664525,seed) + 1013904223) >>> 0;
      const group = groups[Math.floor(groups.length * seed / 2 ** 32)];
      diff += group.delta;
      n += group.n;
    }
    draws.push(100 * diff / n);
  }
  draws.sort((a,b) => a - b);
  return [draws[.025 * samples - 1], draws[.975 * samples - 1]];
}

export const interval = (rows, reference) => pairedChanges(rows, reference).ci;

export function metrics(rows,mode,ref='base'){
  let top1=0,top3=0,changed=0,gain=0,loss=0;
  const users=new Map();
  for(const r of rows){
    const a=r[mode],b=r[ref],hit=a[0]===r.y,was=b[0]===r.y;
    top1+=hit;top3+=a.includes(r.y);changed+=a[0]!==b[0];
    gain+=hit&&!was;loss+=!hit&&was;
    if(!users.has(r.user))users.set(r.user,{n:0,hits:0});
    const u=users.get(r.user);
    u.n++;u.hits+=hit;
  }
  const macro=[...users.values()].reduce((s,u)=>s+u.hits/u.n,0)/(users.size||1);
  return {top1,top3,changed,gain,loss,macro};
}
export function diagnostics(samples){
  const rows=comparisons(samples,fixedApplicable);
  const result={n:rows.length};
  for(const k of ['base','fixed','always'])result[k]=metrics(rows,k);
  const conflicts=samples.filter(s=>s.base[0]!==s.personal[0]);
  result.cold=samples.filter(s=>!s.evidence).length;
  for(const [key,filter] of Object.entries({
     once:e=>e.total===1, few:e=>e.total>=2&&e.total<=4, many:e=>e.total>=5,
     weakPrior:e=>e.priorMargin<.15,strongPrior:e=>e.priorMargin>=.15,
     fading:e=>e.recent<=e.recentRival
  })){
    const part=conflicts.filter(r=>filter(r.evidence));
    const {gain,loss}=metrics(part,'personal');
    result[key]=[part.length,gain,loss];
  }
  return result;
}
