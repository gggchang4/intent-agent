import { readdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const modes = {base:'无记忆', personal:'原版记忆', adaptive:'新版记忆'};
const apps = {video:'哔哩哔哩', map:'高德地图'};
const phases = {stable:'延续习惯', exception:'临时改变', shift:'持续改变', return:'回到原习惯', cue:'有明确线索'};
const sources = {query_preference:'搜索词线索', recent_habit:'近期偏好', verified_habit:'已核验习惯',
  model:'模型排序', abstained:'未预测点击', sorted_position:'排序后的位置', avoid_reopen:'避免重复打开'};
const modeKeys = Object.keys(modes);
const esc = s=>String(s??'—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const label = (dict,k)=>esc(Object.hasOwn(dict,k)?dict[k]:k);
const count = (rows,fn)=>rows.filter(fn).length;
const verified = r=>r.audit?.verified===true;
const percent = (x,n)=>n?Number((100*x/n).toFixed(1))+'%':'—';
const portion = (x,n)=>n?x+'/'+n:'—';
const signed = n=>n>0?'+'+n:String(n);
const tone = n=>n>0?'plus':n<0?'minus':'muted';

// 只按核验状态选分母。空答、接口错误与未进入候选榜的实际点击均不得算命中。
function hit(r,k,key=1){
  const score=r.scores?.[k], output=r[k];
  if(!score || !output || output.error)return false;
  if(typeof key==='string')return score[key]===true;
  const rank=score.rank;
  return Number.isInteger(rank) && rank>0 && rank<=key && !!output.next_actions?.[rank-1];
}
const total=(rows,k,key=1)=>count(rows,r=>hit(r,k,key));
const diff=(r,key=1)=>Number(hit(r,'adaptive',key))-Number(hit(r,'personal',key));
const delta=(rows,key)=>total(rows,'adaptive',key)-total(rows,'personal',key);

function mainMetric(rows,k,key){
  const n=rows.length, x=total(rows,k,key);
  return `<td><div class="number"><b>${percent(x,n)}</b> <span>${portion(x,n)}</span></div>
    <div class="track"><i style="width:${n?100*x/n:0}%"></i></div></td>`;
}
function overview(rows) {
  const n=rows.length;
  return `<table class="summary"><thead><tr><th>预测方式</th><th>点击 Top 1</th><th>点击 Top 3</th><th>当前任务</th><th>用户意图</th></tr></thead>
    <tbody>${modeKeys.map(k=>`<tr class="${k}"><th scope="row">${modes[k]}</th>
      ${mainMetric(rows,k,1)}${mainMetric(rows,k,3)}
      <td>${portion(total(rows,k,'task'),n)}</td><td>${portion(total(rows,k,'intent'),n)}</td></tr>`).join('')}</tbody>
    </table>`;
}
function grouped(rows,key) {
  const parts = (field,names)=>[...new Set(rows.map(r=>r[field]))].map(value=>{
    const slice=rows.filter(r=>r[field]===value);
    const gain=delta(slice,key);
    return `<tr><th scope="row">${label(names,value)}</th>
      ${modeKeys.map(k=>`<td class="${k}">${portion(total(slice,k,key),slice.length)}</td>`).join('')}
      <td class="${tone(gain)}">${signed(gain)}</td></tr>`;
  }).join('');
  return `<table class="breakdown metric${key}" aria-label="分组 Top ${key} 命中数">
    <thead><tr><th>Top ${key}</th><th>无记忆</th><th>原版</th><th>新版</th><th>净增</th></tr></thead>
    <tbody>${parts('group',apps)}</tbody><tbody>${parts('phase',phases)}</tbody></table>`;
}
const action = a=>esc(a?.label || ({back:'返回', switch_app:'切换应用'})[a?.type] || a?.type || '未给出操作');
function choice(r,k){
  const out=r[k], top=out?.next_actions?.[0];
  const note=!verified(r)?'未计分':!out||out.error?'接口无返回':!top?'空答':hit(r,k,3)?'第 '+r.scores[k].rank+' 位命中':'未进前三';
  return `<div class="choice ${k}"><small>${modes[k]}</small>
    <div>${out&&!out.error?action(top):'—'}</div><small class="${verified(r)&&hit(r,k)?'plus':''}">${note}</small></div>`;
}
function trial(r,i){
  const d=diff(r), valid=verified(r);
  const status=!valid?'未核验':d>0?'纠正':d<0?'误改':hit(r,'adaptive')?'两版均命中':'两版均未中';
  const group=!valid?'unverified':d>0?'corrected':d<0?'regressed':'unchanged';
  const basis=r.adaptive?.basis?.action;
  const note=[Number.isInteger(r.history_size)?'预测前历史 '+r.history_size+' 条':null,
    basis?'新版依据为'+label(sources,basis):null, typeof r.audit?.proof==='string'?esc(r.audit.proof):null].filter(Boolean);
  return `<article class="${group}">
    <div class="flex"><small>${String(i+1).padStart(2,'0')}　${label(apps,r.group)}　·　${label(phases,r.phase)}</small>
      <strong class="${valid?tone(d):'muted'}">${status}</strong></div>
    <div class="flex query"><h3>${esc(r.query)}</h3><div>实际点击 <b>${action(r.actual)}</b></div></div>
    <div class="choices">${modeKeys.map(k=>choice(r,k)).join('')}</div>
    <p class="note">${note.join('　·　')}</p>
    <details><summary>查看本次轨迹、三组预测和核验记录</summary>
      <pre>${esc(JSON.stringify(r,null,2))}</pre></details>
  </article>`;
}
function radio(name,id,title,checked=false){
  return `<input class="tab" type="radio" name="${name}" id="${id}" ${checked?'checked':''}><label for="${id}">${title}</label>`;
}
function offline(rows,audit){
  if(!audit || rows.length===0)return '';
  const n=rows.length, frozen=r=>audit.controls[r.id].adaptive_frozen.rank===1;
  if(audit.tested!==n || !rows.every(r=>audit.controls?.[r.id]?.adaptive_frozen) ||
      audit.adaptive.top1!==total(rows,'adaptive') || audit.adaptive.top3!==total(rows,'adaptive',3))
    throw Error('离线对照与已核验样本不一致，请重新运行 audit.mjs');
  const corrected=count(rows,r=>!frozen(r)&&hit(r,'adaptive'));
  const lost=count(rows,r=>frozen(r)&&!hit(r,'adaptive'));
  const line=(title,s)=>`<tr><th scope="row">${title}</th><td>${portion(s.top1,n)}</td><td>${portion(s.top3,n)}</td></tr>`;
  return `<section>
    <h2>同批离线对照 · 反馈带来多少变化？</h2>
    <p class="note">固定新版排序规则和模型输出，仅改变可用的历史。空历史组仍会参考搜索词线索。</p>
    <table class="breakdown offline"><thead><tr><th>新版可用的历史</th><th>点击 Top 1</th><th>点击 Top 3</th></tr></thead><tbody>
      ${line('空历史',audit.adaptive_empty)}
      ${line('冻结上轮 '+audit.initial+' 条',audit.adaptive_frozen)}
      ${line('逐次加入反馈',audit.adaptive)}
    </tbody></table>
    <p class="note">与冻结历史相比，逐次更新后首选纠正 <b class="plus">${corrected}</b> 次，误改 <b class="minus">${lost}</b> 次，前三命中从 ${portion(audit.adaptive_frozen.top3,n)} 变为 ${portion(audit.adaptive.top3,n)}。只按同一页面最常点击的按钮预测，首选命中 ${portion(audit.frequency.top1,n)}。</p>
  </section>`;
}
function patchSection(data,rows){
  if(!data)return '';
  const {replay:r,live:l}=data;
  if(r.n!==rows.length || r.before!==total(rows,'adaptive',3) || l.rows.length!==data.saved_before_tap ||
    !rows.every(x=>r.rows.some(y=>y.id===x.id && y.before===x.scores.adaptive.rank)))throw Error('请重新核验备选实验');
  const rank=i=>i?'第 '+i+' 位':'未命中';
  const detail=l.rows.map(x=>`<tr><th scope="row">${esc(x.query)}</th><td>${esc(x.actual)}</td><td>${rank(x.before)}</td>
    <td class="${x.after&&!x.before?'plus':!x.after?'minus':''}">${rank(x.after)}</td></tr>`).join('');
  return `<section class="patch"><h2>后续补测　·　两种偏好接近时，保留哪些备选？</h2>
    <p class="note">搜索“鲸鱼纪录片”时，两种筛选的近期权重接近，模型只推荐了视频。补丁保留首选，把同一对象下有历史支持的筛选项补进前三。</p>
    <div class="panels">${[[r,'同批离线回放'],[l,'新增真机补测 · 哔哩哔哩']].map(([g,title])=>`<div>
      <small>${title}</small><div>前三命中　<b>${portion(g.before,g.n)} → ${portion(g.after,g.n)}</b></div>
      <small>首选保持 ${portion(g.top1,g.n)}</small></div>`).join('')}</div>
    <p class="note">补测沿用前 ${data.initial} 次已核验的操作，测试时继续逐次更新。两组结果单独计分。首次点击“弹幕多”未进入前三。</p>
    <details open><summary>查看补测中实际点击的排名</summary>
      <table class="checks"><thead><tr><th>搜索词</th><th>实际点击</th><th>补丁前</th><th>补丁后</th></tr></thead>
      <tbody>${detail}</tbody></table>
    </details>
   </section>`;
}
export function render(rows,audit=null,patch=null,packet=null){
  const records=[...rows].sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
  const valid=records.filter(verified), n=valid.length;
  const better=count(valid,r=>diff(r)>0), worse=count(valid,r=>diff(r)<0), gain=better-worse;
  const errorCount=count(valid,r=>modeKeys.some(k=>!r[k]||r[k].error));
  const dates=[...new Set(records.map(r=>r.observed_at).filter(s=>Number.isFinite(Date.parse(s)))
    .map(s=>new Date(s).toLocaleDateString('zh-CN',{timeZone:'Asia/Singapore'})))];
  const models=[...new Set(records.map(r=>r.model).filter(Boolean))].map(esc);
  const badge=[dates.join(' 至 '),'HarmonyOS / USB',...models].filter(Boolean).join('　·　');
  const change=!n?'暂无已核验操作':gain?'新版比原版'+(gain>0?'多':'少')+'命中 '+Math.abs(gain)+' 次':'新版与原版首选命中数相同';
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 1 · 习惯变化与反馈学习</title>
<style>
*{box-sizing:border-box}
:root{--ink:#132e42;--muted:#526b7c;--line:#dce5ea;--blue:#235fa3;--green:#086f61;--warn:#a9441f}
body{background:#f4f7fa;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;margin:0;font-variant-numeric:tabular-nums}
main{width:min(1000px,93%);margin:34px auto 70px}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(24px,4vw,32px);margin:10px 0 14px}
h2{font-size:18px}h3{font-size:18px}
.flex{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px 12px}
.brand{font-weight:700;color:var(--blue)}
small,.note,.muted{color:var(--muted)}small,.note{font-size:13px}
.plus{color:var(--green)}.minus{color:var(--warn)}
section,article{background:white;border:1px solid var(--line);border-radius:15px;padding:20px 24px;margin:14px 0}
.lead{margin-bottom:14px}.lead b{font-size:17px}.lead span{font-size:14px}
table{border-collapse:collapse;width:100%;text-align:center;font-size:14px;table-layout:fixed}
th,td{padding:10px 8px}
th{text-align:left;font-weight:550}
thead th{color:var(--muted);font-weight:400;text-align:center;font-size:13px;padding-top:3px}
thead th:first-child{text-align:left}
tbody tr{border-top:1px solid #e6edf1}
tbody+tbody tr:first-child{border-top:2px solid #d2e0e7}
thead th:first-child,tbody th{width:21%}
.summary thead th:nth-child(2),.summary thead th:nth-child(3){width:25%}
.summary tbody td:nth-child(n+4){font-size:16px}
.summary tr>*:nth-child(2){padding-right:22px}.summary tr>*:nth-child(3){padding-left:22px}
.summary .adaptive{background:#eff9f6;color:#095e53}
.number{display:flex;justify-content:space-between;align-items:baseline;gap:4px}
.number b{font-size:20px;line-height:1.2}.number span{font-size:13px;color:var(--muted)}
.track{height:6px;background:#e6edf2;border-radius:8px;overflow:hidden;margin-top:7px}
.track i{display:block;background:#8499a9;height:100%;border-radius:inherit}
.personal .track i{background:var(--blue)}.adaptive .track i{background:var(--green)}
.note{margin-top:12px}.breakdown tbody .adaptive{font-weight:700}.breakdown th,.breakdown td{padding-block:8px}
.tab{position:absolute;height:1px;width:1px;opacity:0}
label{display:inline-block;cursor:pointer;border:1px solid transparent;border-radius:6px;font-size:13px;color:var(--muted);padding:4px 10px}
.tab:focus-visible+label{outline:2px solid #144675}
.tab:checked+label{color:#134f91;background:#e8f1fb;font-weight:600}
.grouped,.trials{position:relative}
.grouped h2,.trials h2{display:inline-block;min-width:125px;margin-right:10px;vertical-align:middle}
.breakdown{margin-top:10px}
#first:checked~.metric3,#three:checked~.metric1,
#fixed:checked~article:not(.corrected),#lost:checked~article:not(.regressed){display:none}
.offline th:first-child{width:42%}.method{margin:16px 4px 26px}
.panels{margin-top:12px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:8px}
.panels>div{background:#f1f6fb;padding:12px 16px;border-radius:8px}.panels b{font-size:19px;color:var(--blue)}
.checks th:first-child{width:34%}.patch summary{margin:8px 0}.checks td,.checks th{padding-block:6px}
summary{color:var(--blue);font-size:13px;cursor:pointer;padding-block:5px}
article{padding-bottom:11px}.query{margin-top:5px}.query h3,.query b{overflow-wrap:anywhere}
.query div{font-size:14px;color:var(--muted)}.query b{color:var(--ink);margin-left:5px;font-size:16px}
.choices{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));background:#f5f8fa;margin-top:12px;border-radius:8px}
.choice{padding:8px 14px;overflow-wrap:anywhere}.choice+.choice{border-left:1px solid var(--line)}
.choice div{margin-block:4px}.choice.adaptive div{font-weight:650}
pre{overflow:auto;max-height:460px;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 monospace;background:#112b3d;color:#f2f7fa;border-radius:9px;padding:15px}
@media(max-width:690px){
 main{width:95%;margin-top:16px}body{font-size:14px}
 section,article{padding:14px 12px;margin:10px 0}
 .lead{margin-bottom:8px}.lead b{font-size:16px}
 th,td{padding:9px 3px}table{font-size:13px}
 .summary thead th:nth-child(2),.summary thead th:nth-child(3){width:22%}
 .summary tr>*:nth-child(2){padding-right:5px}.summary tr>*:nth-child(3){padding-left:5px}
 .summary tbody td:nth-child(n+4){font-size:13px}
 .number{display:block}.number b,.number span{display:block}.number b{font-size:15px}.number span{font-size:12px}
 .track{margin-top:4px;height:4px}thead th{font-size:12px}
 .trials h2{display:block;margin:0 0 8px 3px}.grouped h2{min-width:0}
 .choice{padding:8px;font-size:13px}.choice small{display:block;font-size:12px}
 h2,h3{font-size:16px}small,.note{font-size:12px}
 label{font-size:12px;padding:4px 8px}
 .query{display:block}.query div{margin-top:3px}.query b{font-size:14px}
}
@media(max-width:390px){
 th,td{padding-inline:1px}.summary thead th,.summary tbody th{font-size:11px}
 .number b{font-size:13px}.choice{padding:7px 5px}label{padding:3px 5px}
}
</style></head>
<body><main>
<header class="flex"><span class="brand">Agent 1　·　真机对照实验</span><small>${badge}</small></header>
<h1>用户习惯改变后，预测能否跟上？</h1>
<section>
 <div class="flex lead"><b>${change}</b><span>首选纠正 <strong class="plus">${better}</strong> 次　误改 <strong class="minus">${worse}</strong> 次</span></div>
 ${overview(valid)}
 <p class="note">本轮 ${records.length} 次点击，${n} 次通过核验。任务仅覆盖路线规划和视频观看，意图仅覆盖查路线和看视频。</p>
</section>
<section class="grouped">
 <h2>分组结果</h2>
 ${radio('metric','first','Top 1',true)}${radio('metric','three','Top 3')}
 ${grouped(valid,1)}${grouped(valid,3)}
 <p class="note">同一批操作分别按应用和行为阶段统计。净增为新版与原版的命中次数之差。</p>
</section>
${offline(valid,audit)}
${patchSection(patch,valid)}
${packet?`<section><h2>交给 Agent 2 的语义快照</h2>
  <p class="note">当前版本回放第 7 次操作，保留实测排序，按最终首选同步目标和控件引用。</p>
  <p>${esc(packet.summary)}</p>
  <details><summary>展开完整 JSON</summary><pre>${esc(JSON.stringify(packet,null,2))}</pre></details>
</section>`:''}
<div class="method">
 <p class="note">主实验中，哔哩哔哩在“播放多”和“新发布”之间切换，高德地图在“高级筛选”和“耗时最短”之间切换。</p>
 <p class="note">两版记忆均从上轮已核验操作开始。三组共用点击前的轨迹和同一次模型输出。预测保存后，手机按脚本点击，核验通过后才将反馈加入两版共同的历史。</p>
 <p class="note">脚本等待预测后再点击，未测自然操作下的提前量。${errorCount?'有 '+errorCount+' 条记录的预测不完整。':''}</p>
</div>
<div class="trials">
 <h2>主实验逐次预测</h2>
 ${radio('trial','all','全部 '+records.length,true)}${better?radio('trial','fixed','纠正 '+better):''}${worse?radio('trial','lost','误改 '+worse):''}
 ${records.map(trial).join('')}
</div>
</main></body></html>`;
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const root=new URL('records/',import.meta.url), rows=[];
  for(const file of (await readdir(root)).filter(name=>name.endsWith('.json')).sort()){
    const r=JSON.parse(await readFile(new URL(encodeURIComponent(file),root),'utf8'));
    if(!r.id || !r.group || !r.phase || typeof r.audit?.verified!=='boolean')throw Error('记录缺少字段 '+file);
    rows.push(r);
  }
  const audit=JSON.parse(await readFile(new URL('audit.json',import.meta.url),'utf8'));
  const patch=JSON.parse(await readFile(new URL('followup/audit.json',import.meta.url),'utf8'));
  const packet=JSON.parse(await readFile(new URL('agent2-example.json',import.meta.url),'utf8'));
  const html=render(rows,audit,patch,packet);
  if(!process.argv.includes('--check'))await writeFile(new URL('report.html',import.meta.url),html,'utf8');
  console.log('点击',rows.length,'已核验',count(rows,verified),'未核验',count(rows,r=>!verified(r)));
}
