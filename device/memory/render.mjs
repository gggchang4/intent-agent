import { readdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { controls, frequent } from './controls.mjs';

const apps = {video:'哔哩哔哩', map:'高德地图'};
const esc = s => String(s ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const app = r => esc(Object.hasOwn(apps,r.group) ? apps[r.group] : r.group);
const ok = r => r.audit?.verified === true;
const used = r => r.personal?.basis?.action === 'verified_habit';
const count = (rows, f) => rows.filter(f).length;
const number = n => Number(n.toFixed(1));
const rate = (n,total) => total ? number(100*n/total)+'%' : '—';
const signed = n => (n>0?'+':'')+n;
const color = n => n>0?'good':n<0?'bad':'muted';
const first = (r,mode) => r[mode]?.next_actions?.[0];
const action = a => esc(a?.label || ({back:'返回',switch_app:'切换应用'})[a?.type] || a?.type || '未给出操作');
function hit(r,mode,key=1) {
  const score = r.scores?.[mode];
  if(!r[mode] || !score) return false;
  if(typeof key==='string') return score[key]===true;
  return Number.isInteger(score.rank) && score.rank>0 && score.rank<=key &&
    !!r[mode].next_actions?.[score.rank-1];
}
const diff = r => Number(hit(r,'personal'))-Number(hit(r,'base'));
const pair = (rows,key) => ['base','personal'].map(mode=>count(rows,r=>hit(r,mode,key)));
const fraction = (n,total) => total ? n+' / '+total : '—';
const arrow = ([a,b],n) => n ? `<span class="from">${a}/${n}</span> → <b>${b}/${n}</b>` : '—';

function metric(rows,key,title) {
  const [a,b]=pair(rows,key), n=rows.length;
  const stat=(name,k,klass)=>`<div class="bar ${klass}"><span>${name}</span><div class="track"><i style="width:${n?k/n*100:0}%"></i></div>
    <strong>${rate(k,n)}</strong><small>${fraction(k,n)}</small></div>`;
  return `<div class="metric"><div class="heading"><h2>${title}</h2>
    <b class="${color(b-a)}">${!n?'—':a===b?'无变化':signed(number(100*(b-a)/n))+' 个百分点'}</b></div>
    ${stat('无记忆',a,'plain')}${stat('有记忆',b,'memory')}</div>`;
}

function splitRow(title,rows) {
  const [a,b]=pair(rows,1);
  return `<div class="split"><span>${title}</span><span>${arrow([a,b],rows.length)}</span>
    <span>${arrow(pair(rows,3),rows.length)}</span><b class="${color(b-a)}">${rows.length?signed(b-a):'—'}</b></div>`;
}

function memory(r) {
  if(!r.personal) return '未返回结果';
  if(!used(r)) return '未使用记忆';
  const m=r.personal.memory_evidence?.find(x=>x.source==='personal_L3' && x.total);
  return '采用记忆'+(m?' · '+esc(m.support)+'/'+esc(m.total)+' 次支持':'');
}

function prediction(r,mode) {
  const rank=r.scores?.[mode]?.rank;
  const a=first(r,mode);
  const result=!r[mode]?'无返回':!ok(r)?'未计分':!a?'空答':hit(r,mode,3)?'第 '+rank+' 位命中':'前 3 位未命中';
  return `<div><small>${mode==='base'?'无记忆':'有记忆'} <span class="${ok(r)&&hit(r,mode)?'good':''}">${result}</span></small>
    <div>${r[mode]?action(a):'—'}</div></div>`;
}
const json = (label,data) => `<details><summary>${label}</summary><pre>${esc(JSON.stringify(data,null,2))}</pre></details>`;
function sample(r,i) {
  const d=diff(r);
  const badge=!ok(r)?'未核验':d>0?'纠正':d<0?'误改':hit(r,'base')?'均命中':'均未命中';
  const details=[memory(r),typeof r.audit?.proof==='string'?esc(r.audit.proof):''].filter(Boolean);
  return `<article>
    <div class="heading"><h3><small>${String(i+1).padStart(2,'0')} · ${app(r)}</small> ${esc(r.query)}</h3>
      <b class="${ok(r)?color(d):'muted'}">${badge}</b></div>
    <div class="choices"><div><small>实际点击</small><div>${r.actual?action(r.actual):'—'}</div></div>
      ${prediction(r,'base')}${prediction(r,'personal')}</div>
    <div class="note">${details.join('　·　')}</div>
    ${json('查看输入、两组预测与核验记录',r)}</article>`;
}

function learning(group,rows) {
  const entries=rows.filter(r=>r.group===group);
  const frequencies=new Map();
  for(const r of entries.filter(ok)) {
    const key=r.actual?.label??r.actual?.type;
    frequencies.set(key,(frequencies.get(key)??0)+1);
  }
  const items=[...frequencies.entries()].map(([label,n])=>'“'+esc(label)+'” × '+n).join('、');
  return `<details class="learn"><summary>${app({group})}　${items||'暂无已核验操作'}</summary>
    ${entries.map(r=>json(esc(r.query)+'　·　'+action(r.actual)+'　·　'+(ok(r)?'已核验':'未核验'),r)).join('')}</details>`;
}

export function render(rows,diagnostics=null) {
  const records=[...rows].sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
  const learn=records.filter(r=>r.split==='learn'), test=records.filter(r=>r.split==='test');
  const valid=test.filter(ok), n=valid.length;
  const groups=[...new Set(records.map(r=>r.group))];
  const better=count(valid,r=>diff(r)>0), worse=count(valid,r=>diff(r)<0);
  const errors=count(valid,r=>!r.base||!r.personal);
  const change=better===worse?'首选命中数持平':`首选${better>worse?'多':'少'}命中 <b class="${color(better-worse)}">${Math.abs(better-worse)}</b> 次`;
  const models=[...new Set(test.map(r=>r.model).filter(Boolean))].map(esc).join(' / ');
  const date=records[0]?.observed_at;
  const when=Number.isFinite(Date.parse(date))?new Date(date).toLocaleDateString('zh-CN',{timeZone:'Asia/Singapore'}):'';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent 1 · 个人记忆对照实验</title>
<style>
*{box-sizing:border-box}
:root{--ink:#142d43;--muted:#526a7c;--line:#dbe5eb;--teal:#067565;--blue:#2058a7}
body{margin:0;background:#f5f8fa;color:var(--ink);font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{width:min(1020px,93%);margin:34px auto 80px}p{margin:8px 0}h1,h2,h3{margin:0;line-height:1.45}
h1{font-size:clamp(24px,3vw,32px);margin:12px 0 4px}h2{font-size:18px}h3{font-size:16px}
.heading{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px}
.heading>b{font-size:14px}.heading h3 small{margin-right:8px}.brand{color:var(--blue);font-weight:700}
small,.muted,.note,.from{color:var(--muted)}small,.note{font-size:13px;font-weight:400}
.good{color:var(--teal)}.bad{color:#a3441c}
section,article,.learn{border-radius:14px;background:white;border:1px solid var(--line);padding:20px 22px;margin:14px 0}
.duo{display:grid;grid-template-columns:1fr 1fr;gap:36px}.bar{display:grid;grid-template-columns:auto 1fr 65px 58px;align-items:center;text-align:right;gap:10px;margin-top:14px;font-size:14px}
.track{height:9px;border-radius:20px;background:#ebf0f4;overflow:hidden}.track i{height:100%;display:block;background:#90a8bf}
.memory,.memory strong{color:var(--teal)}.memory i{background:var(--teal)}.bar strong{font-size:17px}
.gain{border-top:1px solid var(--line);padding-top:14px;margin:17px 0 0}.gain b{font-size:17px}
.split{display:grid;grid-template-columns:25% 31% 31% 13%;align-items:center;padding:8px 0;text-align:center}
.split>span:first-child{text-align:left}.split+.split{border-top:1px solid #eaf0f4}.column{color:var(--muted);font-size:13px}
.choices{display:grid;grid-template-columns:22% 39% 39%;margin:12px 0;padding:10px 0;background:#f5f8fb;border-radius:8px}
.choices>div{padding:0 14px;min-width:0;overflow-wrap:anywhere}.choices>div+div{border-left:1px solid var(--line)}
.choices small{display:block;margin-bottom:3px}.choices small span{padding-left:7px}
summary{cursor:pointer;color:var(--blue);font-size:13px;padding:6px 0;overflow-wrap:anywhere}
pre{margin:5px 0;background:#112a3d;color:#e6eff6;max-height:470px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.55 monospace;padding:16px;border-radius:8px}
.learn{padding:8px 20px}.learn>summary{font-size:15px;font-weight:600;color:var(--ink)}
.section-title{margin:26px 0 8px}article{padding-bottom:12px}.note{margin-top:10px}
@media(max-width:740px){
 body{font-size:14px}main{margin:16px auto 46px}section,article{padding:14px}.duo{grid-template-columns:1fr;gap:20px}
 .split{grid-template-columns:23% 31% 31% 15%;font-size:12px}.column{font-size:11px}.bar{margin-top:8px;gap:6px}
 .choices{grid-template-columns:1fr 1fr}.choices>div{padding:0 10px}.choices>div:first-child{display:flex;gap:8px;align-items:center;grid-column:1/-1;border-bottom:1px solid var(--line);margin-bottom:8px;padding-bottom:7px}
 .choices>div:nth-child(2){border-left:none}.choices small span{display:block;padding:0}.choices>div:first-child small{margin:0;white-space:nowrap}
 .heading h3 small{display:block}small,.note{font-size:12px}.learn{padding:6px 12px}
}
</style></head>
<body><main>
<header class="heading"><span class="brand">Agent 1　·　真机对照实验</span><small>${[when,'HarmonyOS / USB',models].filter(Boolean).join('　·　')}</small></header>
<h1>个人记忆如何影响下一步预测</h1>
<p class="muted">${learn.filter(ok).length} 次已核验学习操作　·　${test.length} 次验证操作　·　${n} 次纳入对照</p>
<p>模拟同一位用户的两种习惯。搜索视频后先按播放量排序，查看火车方案时先打开高级筛选。每个场景各安排一次临时改变。</p>
<section>
 <div class="duo">${metric(valid,1,'点击 Top 1')}${metric(valid,3,'点击 Top 3')}</div>
 <p class="gain">采用记忆 ${count(valid,used)} 次。纠正 <b class="good">${better}</b> 次，误改 <b class="bad">${worse}</b> 次，${change}。</p>
 <p class="note">当前任务命中　${arrow(pair(valid,'task'),n)}　　意图命中　${arrow(pair(valid,'intent'),n)}　　（无记忆 → 有记忆）</p>
</section>
<section>
 <h2>分组结果</h2>
 <div class="split column"><span>验证组</span><span>Top 1 命中</span><span>Top 3 命中</span><span>首选净增</span></div>
 ${splitRow('延续习惯',valid.filter(r=>r.variant==='routine'))}
 ${splitRow('临时改变',valid.filter(r=>r.variant==='exception'))}
 ${groups.map(group=>splitRow(app({group}),valid.filter(r=>r.group===group))).join('')}
 <p class="note">箭头方向为无记忆 → 有记忆。按行为和应用分别分组，两种分组使用同一批验证样本。</p>
</section>
${valid.some(r=>r.variant==='exception')?`<p><b>例外操作</b>　${valid.filter(r=>r.variant==='exception').map(r=>{
 const pos=m=>r.scores[m].rank?'第 '+r.scores[m].rank+' 位':'未进前三';
 return '“'+esc(r.query)+'”实际点“'+esc(r.actual.label)+'”，'+(pos('base')===pos('personal')?'两组均'+pos('base'):pos('base')+' → '+pos('personal'))+'。';
}).join(' ')}</p>`:''}
${diagnostics ? `<details class="learn"><summary>额外对照 · 记忆数量、不同用户和纯频率预测</summary>
 <p class="note">用相同的模型输出离线复算。每个场景各取最早的若干条学习记录，检验记忆生效的条件。</p>
 <div class="split column"><span>每场景历史</span><span>采用记忆</span><span>首选命中</span><span>前三命中</span></div>
 ${diagnostics.profiles.map(p=>`<div class="split"><span>${p.other_user?'另一用户':p.records_per_app+' 条'}</span><span>${p.adopted}/${p.n}</span><span>${p.top1}/${p.n}</span><span>${p.top3}/${p.n}</span></div>`).join('')}
 <p class="note">只按同一应用和页面最常点击的按钮预测，首选命中 ${diagnostics.frequency.top1}/${n}，与记忆组有 ${diagnostics.frequency.same_as_personal}/${n} 次首选相同。当前的两种固定习惯可通过简单频率统计解释。</p>
 </details>` : ''}
<p class="note"><b>如何对照</b>　每次验证使用相同的点击前轨迹，只调用一次模型。两组共享模型输出，个人记忆仅在本地参与操作重排。两组预测都保存后，手机再按预定脚本点击。</p>
<p class="note"><b>如何学习</b>　同一场景在近 30 天内至少有 3 个独立会话支持同一操作，且支持率达到 75%，才考虑采用该习惯。验证期间冻结记忆，验证结果不参与学习。</p>
<p class="note"><b>如何计分</b>　只统计验证阶段经真机页面核验的操作，空答和接口错误按未命中计。未核验 ${test.length-n} 次，已纳入的样本中有 ${errors} 次缺少预测结果。结果仅反映本次模拟习惯。</p>
<h2 class="section-title">学习记录</h2>
${groups.map(g=>learning(g,learn)).join('')}
<div class="section-title heading"><h2>逐次预测</h2><small>按时间排列 · 标记按首选点击计算</small></div>
${test.map(sample).join('')}
</main></body></html>`;
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const root=new URL('records/',import.meta.url);
  const rows=[];
  for(const name of (await readdir(root)).filter(s=>s.endsWith('.json')).sort()){
    const r=JSON.parse(await readFile(new URL(encodeURIComponent(name),root),'utf8'));
    if(!['learn','test'].includes(r.split) || !r.group || typeof r.audit?.verified!=='boolean')
      throw Error('实验记录字段缺失 '+name);
    rows.push(r);
  }
  rows.sort((a,b)=>a.observed_at.localeCompare(b.observed_at));
  const report=render(rows,{profiles:controls(rows),frequency:frequent(rows)});
  if(!process.argv.includes('--check'))await writeFile(new URL('report.html',import.meta.url),report,'utf8');
  console.log('已核验学习',count(rows,r=>r.split==='learn'&&ok(r)),'已核验验证',count(rows,r=>r.split==='test'&&ok(r)));
}
