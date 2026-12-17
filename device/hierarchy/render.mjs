import {readdir,readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {prepare} from '../../demo/engine.mjs';
import {behaviorLabels,category,phasePrediction} from '../../demo/hierarchy.mjs';

const esc=value=>String(value??'—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const name=(dict,key)=>Object.hasOwn(dict,key)?dict[key]:key??'未预测';
const behaviorName=type=>name(behaviorLabels,type);
const basis={
  family_history:'相似场景的行为记录',page_options:'页面上的可点击控件都属于同一类',
  rank_consensus:'多项候选指向同一行为',family_rank:'按行为类别重排',recent_habit:'近期偏好',
  verified_habit:'已核验的按钮偏好',query_preference:'搜索词线索',model:'首选操作的类别',
  sorted_position:'排序后的卡片位置',avoid_reopen:'避免重复打开详情',local_search:'本地识别检索提交',
  trajectory_history:'历史入口选择',post_filter:'刚执行过同一排序',page_affordance:'仅预测类别',
  media_alternative:'按搜索词匹配和卡片位置调整视频备选',abstained:'未预测点击'
};
const count=(rows,test)=>rows.filter(test).length;
const tone=n=>n>0?'gain':n<0?'loss':'quiet';
const signed=n=>n>0?'+'+n:String(n);
const percent=(x,n)=>n?Number((100*x/n).toFixed(1))+'%':'—';
const fraction=(x,n)=>n?x+'/'+n:'—';
const metrics={behavior:'行为类别',top1:'操作 Top 1',top3:'操作 Top 3'};
const keys=Object.keys(metrics);
const versions={before:'原版 V3',after:'分层修订版'};
const versionsBySet={validation:'分层修订版',main:'分层初版',offline:'修订版 · 离线'};
const labels=action=>action?.label||({back:'返回',switch_app:'切换应用'})[action?.type]||action?.type||'未预测';

// 行为类别与点击控件独立统计。旧版只对首选动作做同一套类别映射。
function trial(r,i,set='main'){
  const v=r.frames.at(-1).current_view;
  const ref=v.targets[r.actual.target_id], truth=category({...ref,type:r.actual.type});
  if(!ref || truth!==r.gold_behavior)throw Error(r.id+' 控件与行为类别不一致');
  const result={r,set,index:i+1,app:v.app,scene:r.scene,truth,valid:r.audit.verified===true};
  for(const k of Object.keys(versions)){
    const actions=r[k].next_actions;
    const type=k==='before'?category(actions[0]):r.after.next_behavior?.type??null;
    const rank=r.scores[k].rank;
    const hit=Number.isInteger(rank)&&rank>=1&&rank<=3;
    if(hit && actions[rank-1]?.target_id!==r.actual.target_id)throw Error(r.id+' 实际点击与排名不一致');
    result[k]={type,rank,behavior:type===truth,top1:rank===1,top3:hit,coarse:!!type&&!actions.length};
  }
  return result;
}
const diff=(row,m)=>Number(row.after[m])-Number(row.before[m]);
const hits=(rows,k,m)=>count(rows,t=>t[k][m]);
const change=(rows,m)=>hits(rows,'after',m)-hits(rows,'before',m);
function metricCell(rows,version,m){
  const n=rows.length,x=hits(rows,version,m);
  return `<td class="${version}"><div class="score"><b>${percent(x,n)}</b><small>${fraction(x,n)}</small></div>
   <div class="track"><i style="width:${n?x*100/n:0}%"></i></div></td>`;
}
function overview(rows){
  const scores=keys.map(m=>{
    const rise=count(rows,t=>diff(t,m)>0),fall=count(rows,t=>diff(t,m)<0);
    return `<tr><th scope="row">${metrics[m]}</th>${metricCell(rows,'before',m)}${metricCell(rows,'after',m)}
      <td><strong class="${tone(rise-fall)}">${signed(rise-fall)}</strong>
      <small>${rise} 得 · ${fall} 失</small></td></tr>`;
  }).join('');
  return `<table class="overview"><thead><tr><th>预测目标</th><th>原版 V3</th><th>分层修订版</th><th>净增次数</th></tr></thead>
    <tbody>${scores}</tbody></table>`;
}
function breakdown(rows,field,title){
  const groups=new Map();
  for(const t of rows){
    const key=t[field];
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(t);
  }
  const items=[...groups].map(([group,subset])=>{
    const cells=keys.map(m=>{
      const d=change(subset,m);
      return `<td>${hits(subset,'before',m)} <span class="quiet">→</span> ${hits(subset,'after',m)}
        <b class="${tone(d)}">${d?signed(d):'—'}</b></td>`;
    }).join('');
    return `<tr><th scope="row">${esc(group)} <small>×${subset.length}</small></th>${cells}</tr>`;
  }).join('');
  return `<table class="group ${field}"><thead><tr><th>${title}</th>${Object.values(metrics).map(m=>'<th>'+m+'</th>').join('')}</tr></thead><tbody>${items}</tbody></table>`;
}
function reason(r){
  const b=r.after.next_behavior;
  if(!b)return '未给出行为类别';
  const e=b.evidence, notes=[name(basis,b.basis)];
  if(b.alternative_basis)notes.push(name(basis,b.alternative_basis));
  if(e && Number.isFinite(e.support)&&e.total)notes.push('同类历史 '+e.support+'/'+e.total);
  if(Number.isFinite(e?.recent_share))notes.push('近期加权占比 '+percent(e.recent_share,1));
  const action=r.after.next_actions[0];
  const hit=r.after.memory_evidence?.find(h=>h.total && action?.memory_refs?.includes(h.id));
  if(hit)notes.push('首选控件历史 '+hit.support+'/'+hit.total);
  return notes.map(esc).join(' · ');
}
function compare(t,k){
  const result=t[k], output=t.r[k];
  const type=k==='after'?output.next_behavior?.label??behaviorName(result.type):behaviorName(result.type);
  const score=!t.valid?'未计分':result.coarse?'操作未命中':result.top1?'首选命中':result.top3?'第 '+result.rank+' 位命中':'未进前三';
  return `<div class="prediction"><small>${k==='before'?versions.before:versionsBySet[t.set]}</small>
    <p class="${t.valid&&result.behavior?'gain':''}">${esc(type)}</p>
    <strong>${result.coarse?'未指定控件':esc(labels(output.next_actions[0]))}</strong>
    <small class="${t.valid&&result.top1?'gain':''}">${score}</small></div>`;
}
const filters={
  all:['全部',()=>true],
  changed:['类别变化',t=>t.before.type!==t.after.type],
  gained:['纠正首选',t=>diff(t,'top1')>0],
  lost:['误改首选',t=>diff(t,'top1')<0],
  partial:['类别对，首选未中',t=>t.after.behavior&&!t.after.top1],
  coarse:['只报类别',t=>t.after.coarse],
  miss:['类别未中',t=>!t.after.behavior]
};
function card(t,appIndex){
  const {r}=t;
  const tags=Object.entries(filters).filter(([, [,test]])=>test(t)).map(([key])=>key).join(' ');
  const status=!t.valid?'未核验':t.after.top1?'首选命中':t.after.behavior?(t.after.coarse?'类别命中，未指定控件':'类别对，首选错'):'类别未中';
  const title=r.frames.find(f=>f.action?.type==='edit')?.action?.region || r.frames.at(-1).current_view.page;
  const notes=keys.filter(m=>diff(t,m)).map(m=>`<b class="${tone(diff(t,m))}">${metrics[m]} ${diff(t,m)>0?'纠正':'误改'}</b>`);
  const detail={id:r.id,actual:r.actual,gold_behavior:r.gold_behavior,model:r.model,
    observed_at:r.observed_at,...(t.set==='offline'?{original_predicted_at:r.predicted_at,before:r.before,offline_replay:r.after}:
    {predicted_at:r.predicted_at,before:r.before,after:r.after}),audit:r.audit};
  return `<article class="${tags} app${appIndex}">
    <div class="flex"><small>${String(t.index).padStart(2,'0')}　${esc(t.app)} · ${esc(t.scene)}</small>
      <strong class="${t.valid&&t.after.top1?'gain':t.valid?'quiet':'loss'}">${status}</strong></div>
    <div class="title flex"><h3>${esc(title)}</h3>${t.valid?notes.join(' '):''}</div>
    <div class="actual">${t.valid?'实际点击':'已发起点击'}　${esc(behaviorName(t.truth))} · <b>${esc(r.actual.label)}</b></div>
    <div class="pair">${compare(t,'before')}${compare(t,'after')}</div>
    <p class="note">分层依据　${reason(r)}</p>
    <p class="note">${t.valid?'核验结果':'未能核实'}　${esc(r.audit.proof)}</p>
    <details><summary>查看两版候选、行为证据和点击回执</summary><pre>${esc(JSON.stringify(detail,null,2))}</pre></details>
  </article>`;
}
const radio=(group,id,text,on=false)=>`<input type="radio" name="${group}" id="${id}"${on?' checked':''}><label for="${id}">${esc(text)}</label>`;
function entries(rows,apps,set){
  const status=Object.entries(filters).map(([key,[text,test]])=>{
    const n=count(rows,test);
    return n?radio(set+'-status',set+'-'+key,text+' '+n,key==='all'):'';
  }).join('');
  const appButtons=apps.length<2?'':`<div class="break"></div>${radio(set+'-app',set+'-any','所有应用',true)}
    ${apps.map((app,i)=>radio(set+'-app',set+'-app'+i,app)).join('')}`;
  return `<div class="trials"><h2>已核验的操作</h2>${status}${appButtons}
    ${rows.map(t=>card(t,apps.indexOf(t.app))).join('')}
    <p class="empty note">当前筛选条件下没有匹配的操作。</p></div>`;
}

function filterStyle({rows,apps,set}){
  const keys=[...Object.keys(filters),...apps.map((_,i)=>'app'+i)];
  const rules=keys.map(key=>'#'+set+'-'+key+':checked~article:not(.'+key+'){display:none}');
  for(const [key,[,test]] of Object.entries(filters)){
    apps.forEach((app,i)=>{
      if(!rows.some(t=>t.app===app&&test(t)))rules.push('#'+set+'-'+key+':checked~#'+set+'-app'+i+':checked~.empty{display:block}');
    });
  }
  return rules.join('\n');
}

function offlineRow(row,memory){
  const r=row.r,ctx=prepare(r.frames,memory);
  const target=ctx.options.find(a=>a.target_id===r.actual.target_id&&a.type===r.actual.type);
  if(!target || category(target)!==r.gold_behavior || memory.some(m=>Date.parse(m.verified_at)>=Date.parse(r.observed_at)))
    throw Error(r.id+' 缺少历史或控件绑定');
  const after=phasePrediction(ctx,r.raw,memory);
  const rank=after.next_actions.slice(0,3).findIndex(a=>a.type===target.type &&
    a.operation===target.operation && a.object_id===target.object_id && a.target_id===target.target_id)+1;
  return trial({...r,after,scores:{before:r.scores.before,after:{rank:rank||null}}},row.index-1,'offline');
}
function group(set,title,list){
  const rows=list.filter(t=>t.valid);
  const apps=[...new Set(rows.map(t=>t.app))];
  return {set,title,apps,rows,unverified:list.filter(t=>!t.valid)};
}
function homeTable(main,offline){
  const lines=[['原版 V3',main.rows,'before'],['分层初版',main.rows,'after'],['修订版',offline.rows,'after']];
  const numbers=lines.map(([title,rows,k],i)=>`<tr><th scope="row">${title}<small>${i===2?'离线回放':'真机'}</small></th>
    ${keys.map(m=>`<td>${fraction(hits(rows,k,m),rows.length)}</td>`).join('')}</tr>`).join('');
  const via=offline.rows.filter(t=>t.r.after.next_behavior?.basis==='trajectory_history');
  const coarse=offline.rows.filter(t=>t.after.coarse);
  const note=[];
  if(via.length)note.push('历史入口偏好参与了 '+via.length+' 次判断，首选纠正 '+count(via,t=>diff(t,'top1')>0)+' 次，误改 '+count(via,t=>diff(t,'top1')<0)+' 次。');
  if(coarse.length)note.push('另有 '+coarse.length+' 次只预测行为类别，类别命中 '+hits(coarse,'after','behavior')+' 次。');
  return `<section>
   <div class="flex"><h2>主测与同批离线回放</h2><small>${main.rows.length} 次已核验　·　${main.unverified.length} 次未核验</small></div>
   <table class="history"><thead><tr><th>版本</th>${Object.values(metrics).map(m=>'<th>'+m+'</th>').join('')}</tr></thead>
    <tbody>${numbers}</tbody></table>
   <p class="note">修订版使用主测时保存的输入和原始预测重新计算。回放用于定位得失，与上方独立复测分开计分。${note.join('')}</p>
  </section>`;
}
function groupView(g){
  const {set,rows,unverified,apps}=g;
  return `<div class="subset ${set}">
    <section>
     <div class="flex"><h2>${g.title} · 分组命中次数</h2><small>原版 V3 → ${versionsBySet[set]}　·　净变化</small></div>
     ${set==='offline'?'<p class="note">沿用主测的点击记录，修订版仅在本地回放。</p>':''}
     ${rows.length?breakdown(rows,'app','应用')+breakdown(rows,'scene','场景'):''}
     <p class="note">两组按不同维度汇总同一批点击，名称后的数字为样本量。</p>
    </section>
    ${unverified.length?`<details class="excluded"><summary>未能核验的点击 · ${unverified.length} 次，不计入命中率</summary>
     ${unverified.map(t=>card(t,-1)).join('')}</details>`:''}
    ${rows.length?entries(rows,apps,set):''}
  </div>`;
}
export function render(records,memory,validation=[],extended=memory){
  const order=rows=>[...rows].sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
  const live=group('validation','独立复测',order(validation).map((r,i)=>trial(r,i,'validation')));
  const main=group('main','主测',order(records).map((r,i)=>trial(r,i)));
  if(extended.length!==memory.length || extended.some((m,i)=>m.receipt!==memory[i].receipt))
    throw Error('冻结历史与扩展轨迹不一致');
  const offline=group('offline','同批回放',main.rows.map(t=>offlineRow(t,extended)));
  const groups=[live,main,offline].filter(g=>g.rows.length+g.unverified.length);
  const all=order([...records,...validation]);
  const dates=[...new Set(all.map(t=>new Date(t.observed_at).toLocaleDateString('zh-CN',{timeZone:'Asia/Singapore'})))];
  const models=[...new Set(all.map(r=>r.model==='local'?'本地规则':r.model))];
  const meta=[dates.join(' 至 '),'HarmonyOS / USB',...models].filter(Boolean).map(esc).join(' · ');
  const histories=count(memory,e=>e.behavior?.selected==='filter');
  const partial=count(live.rows,filters.partial[1]);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 1 · 分层行为预测</title>
<style>
*{box-sizing:border-box}
:root{--ink:#182f42;--muted:#536a7b;--line:#dce6ed;--blue:#215ea0;--green:#087063;--red:#ad4926}
body{margin:0;background:#f4f7fa;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{width:min(960px,93%);margin:32px auto 70px}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(23px,4vw,31px);line-height:1.3;margin:14px 0}
h2,h3{font-size:18px}h3{flex:1 1 50%}
.flex{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 12px}
.brand{font-weight:700;color:var(--blue)}header small{text-wrap:balance}
.note,small,.quiet{color:var(--muted)}.note,small{font-size:13px}.note{margin-top:10px}
.gain{color:var(--green)}.loss{color:var(--red)}
section,article{background:#fff;border:1px solid var(--line);border-radius:14px;padding:19px 24px;margin:14px 0}
table{text-align:center;width:100%;table-layout:fixed;border-collapse:collapse;margin-top:12px;font-size:14px}
th,td{padding:9px 8px}
th{font-weight:560;text-align:left}
thead th{font-weight:400;font-size:13px;color:var(--muted);padding-top:3px}
thead th:not(:first-child){text-align:center}
tbody tr{border-top:1px solid #e5edf1}
.overview th:first-child{width:21%}.overview thead th:last-child{width:18%}
.overview strong{font-size:18px}.overview td:last-child small{display:block}
.overview td.before,.overview td.after{padding-inline:20px}
.score{display:flex;align-items:baseline;justify-content:space-between;gap:6px}
.score b{font-size:21px}.before b{color:var(--blue)}.after b{color:var(--green)}
.track{height:6px;background:#e6edf2;border-radius:6px;overflow:hidden;margin-top:5px}
.track i{display:block;height:100%;border-radius:6px;background:var(--blue)}
.after .track i{background:var(--green)}
.group th:first-child{width:30%}
.group tbody th small{font-weight:400;margin-left:6px}
.group b{display:inline-block;min-width:24px;font-size:13px;margin-left:6px}
.group th,.group td{padding-block:7px}
.group+.group{border-top:2px solid var(--line);margin-top:6px}
.trials{margin-top:24px;position:relative}.trials h2{margin:0 0 6px}
input[type=radio]{position:absolute;width:1px;height:1px;opacity:0}
label{display:inline-block;cursor:pointer;font-size:13px;color:var(--muted);padding:5px 11px;border-radius:6px;margin-right:3px}
input:checked+label{background:#e5eff9;color:#154e8d;font-weight:600}
input:focus-visible+label{outline:2px solid var(--blue)}.break{height:5px}.empty{display:none}
section .note+.note{margin-top:5px}
.history th:first-child{width:32%}.history tbody th small{margin-left:10px;font-weight:400;display:inline-block}
.history tbody tr:last-child{background:#f0f7fa}
.history td{font-size:16px}.history th,.history td{padding-block:8px}
.method{margin:16px 2px 24px}.method summary{font-weight:550}
.tabs{position:relative}.tabs>label{border:1px solid var(--line);font-weight:550;background:white;padding:6px 14px}
.tabs>input:checked+label{background:var(--blue);color:#fff;border-color:var(--blue)}
.subset{display:none}
${groups.map(g=>'#view-'+g.set+':checked~.'+g.set+'{display:block}').join('\n')}
${groups.map(filterStyle).join('\n')}
article{padding-bottom:11px;overflow-wrap:anywhere}
article .title{margin:5px 0 3px}article .title b{font-size:13px}
article .actual{font-size:14px;color:var(--muted)}.actual b{font-size:15px;color:var(--ink)}
.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));margin:12px 0;
 border-radius:9px;background:#f4f7fa}
.prediction{padding:10px 14px;min-width:0}
.prediction+.prediction{border-left:1px solid var(--line)}
.prediction p{font-size:14px;margin-top:4px}
.prediction strong{display:block;font-weight:620;font-size:16px;margin-bottom:4px}
article .note{margin-top:4px}
summary{font-size:13px;cursor:pointer;color:var(--blue);padding-block:6px}
pre{overflow:auto;white-space:pre-wrap;max-height:435px;font:13px/1.5 monospace;padding:14px;border-radius:8px;background:#142c40;color:#f2f8fa}
.excluded{margin:20px 0}
@media(max-width:690px){
 .history td{font-size:14px}.history tbody th small{margin:0;display:block}.history th:first-child{width:28%}
 .tabs>label{padding:6px 9px}.method{margin-bottom:16px}
 main{width:95%;margin-top:17px}body{font-size:14px}section,article{padding:13px 12px;margin:10px 0}
 h2,h3{font-size:16px}small,.note,label,summary{font-size:12px}
 table{font-size:13px}thead th{font-size:12px}.overview th:first-child{width:24%}.overview thead th:last-child{width:23%}
 .overview td.before,.overview td.after{padding-inline:6px}.overview strong{font-size:16px}
 th,td{padding:8px 2px}.score{display:block}.score b{font-size:16px}.score small{display:block}
 .group b{font-size:12px;min-width:0;margin:0 0 0 2px}.group tbody th small{margin-left:1px}
 .track{height:4px}label{padding:5px 8px}.prediction{padding:8px 10px}.prediction strong{font-size:14px}
 article .actual,.prediction p{font-size:13px}
}
@media(max-width:420px){
 section,article{padding-inline:10px}table,thead th{font-size:12px}.group b{display:block;margin:1px 0 0;line-height:1.1}
 .group th:first-child{width:33%}.group th,.group td{padding-block:5px}
 .overview td.before,.overview td.after{padding-inline:4px}
 .overview td:last-child small{font-size:11px}.score b{font-size:14px}label{padding:5px 6px}
}
@media(max-width:355px){.tabs>label{padding:5px;font-size:11px}.history td{font-size:13px}table,thead th{font-size:11px}.score b{font-size:13px}.group tbody th small{display:block}}
</style></head><body><main>
<header class="flex"><span class="brand">Agent 1　·　真机对照实验</span><small>${meta}</small></header>
<h1>分层行为预测能否选对下一步操作？</h1>
<section>
 <div class="flex"><h2>独立真机复测</h2><small>${live.apps.length} 个应用　·　${live.rows.length} 次已核验　·　${live.unverified.length} 次未核验</small></div>
 ${overview(live.rows)}
 ${live.rows.length?`<p class="note">修订版有 <b>${partial}</b> 次猜对行为类别，但首选控件未命中。只报告类别的样本也计入操作分母。得失按同一次点击配对计算。</p>`:'<p class="note">暂无已核验的点击。</p>'}
</section>
${homeTable(main,offline)}
<details class="method"><summary>对照方法与 ${memory.length} 条冻结记忆</summary>
 <p class="note">同一次点击共用相同的前置轨迹、控件树和初始预测。原版 V3 从首选操作映射类别，分层版本直接输出行为类别。操作命中要求控件、动作和对象一致。</p>
 <p class="note">两轮冻结同一批 ${memory.length} 条模拟用户历史，${histories===memory.length?'最终动作均为筛选或排序':'其中 '+histories+' 条以筛选或排序结束'}。修订版额外提取这些轨迹中的入口选择，未增加新反馈。脚本等预测保存后才点击，未测自然操作下的提前量。</p>
</details>
<div class="tabs">
 ${groups.map((g,i)=>radio('view','view-'+g.set,g.title+' '+g.rows.length,i===0)).join('')}
 ${groups.map(groupView).join('')}
</div>
</main></body></html>`;
}

async function load(prefix){
  const folder=new URL(prefix+'records/',import.meta.url);
  const records=await Promise.all((await readdir(folder)).filter(f=>f.endsWith('.json')).sort()
    .map(async f=>JSON.parse(await readFile(new URL(encodeURIComponent(f),folder),'utf8'))));
  const memory=JSON.parse(await readFile(new URL(prefix+'memory.json',import.meta.url),'utf8'));
  return {records,memory};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const main=await load(''),live=await load('validation/');
  const html=render(main.records,main.memory,live.records,live.memory);
  if(!process.argv.includes('--check'))await writeFile(new URL('report.html',import.meta.url),html,'utf8');
  const initial=main.records.filter(r=>r.audit.verified).map((r,i)=>trial(r,i));
  const validation=live.records.filter(r=>r.audit.verified).map((r,i)=>trial(r,i,'validation'));
  const replayed=initial.map(t=>offlineRow(t,live.memory));
  for(const [label,ok] of [['独立复测',validation],['主测',initial],['同批回放',replayed]]){
    console.log(label,'计分',ok.length);
    for(const m of keys)console.log(metrics[m],hits(ok,'before',m),'→',hits(ok,'after',m),signed(change(ok,m)));
  }
}
