import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const count=n=>n.toLocaleString('en-US');
const sign=n=>n>0?'+':n<0?'−':'';
const tone=n=>n>0?'gain':n<0?'loss':'';
const signed=n=>sign(n)+count(Math.abs(n));
const pct=ratio=>(ratio*100).toFixed(2)+'%';
const pp=n=>sign(n)+(n!==0&&Math.abs(n)<0.005?Math.abs(n).toPrecision(2):Math.abs(n).toFixed(2));
const includesZero=ci=>ci&&ci[0]<=0&&ci[1]>=0;

function overview(items){
  const rows=items.map(({id,title,target,n,modes,delta})=>{
    const {fixed,adaptive}=modes;
    const diff=adaptive.top1-fixed.top1;
    return `<tr>
      <th scope="row"><a href="#public-${esc(id)}">${esc(title)}</a><small>${esc(target)}</small></th>
      <td>${pct(fixed.top1/n)}</td><td>${pct(adaptive.top1/n)}</td>
      <td class="${tone(diff)}"><b>${pp(100*diff/n)}</b>${includesZero(delta.ci)?'<sup>*</sup>':''}</td>
    </tr>`;
  });
  return `<div class="overview">
    <table aria-label="公开留出集 Top 1 命中率对比">
      <thead><tr><th scope="col">数据集</th><th scope="col">固定门槛</th><th scope="col">自适应</th><th scope="col">变化 <span>（百分点）</span></th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    ${items.some(r=>includesZero(r.delta.ci))?'<p class="note">* 变化的 95% 区间包含 0。</p>':''}
  </div>`;
}

function score(hits,n){
  return `<td><b>${pct(hits/n)}</b><small>${count(hits)} 次</small>
    <div class="track"><i style="width:${pct(hits/n)}"></i></div></td>`;
}

function rates({modes,n,classes},rows,device){
  const top3=(device||classes!==2)&&rows.every(([key])=>Number.isFinite(modes[key].top3));
  return `<table class="rates">
    <thead><tr><th scope="col">方案</th><th scope="col">Top 1</th>${top3?'<th scope="col">Top 3</th>':''}
      ${device?'':'<th scope="col">用户平均 Top&nbsp;1</th>'}</tr></thead>
    <tbody>${rows.map(([key,name])=>{
      const m=modes[key];
      return `<tr class="${key}"><th scope="row">${name}</th>${score(m.top1,n)}
        ${top3?score(m.top3,n):''}${device?'':`<td>${pct(m.macro)}</td>`}</tr>`;
    }).join('')}</tbody>
  </table>`;
}

function changes({modes},rows){
  return `<table class="changes">
    <caption>相对无个人记忆的首选变化（次）</caption>
    <thead><tr><th scope="col">方案</th><th scope="col">改动</th><th scope="col">纠正</th>
      <th scope="col">误改</th><th scope="col">净增</th></tr></thead>
    <tbody>${rows.filter(([key])=>key!=='base').map(([key,name])=>{
      const {changed,gain,loss}=modes[key];
      return `<tr class="${key}"><th scope="row">${name}</th><td>${count(changed)}</td>
        <td>${count(gain)}</td><td>${count(loss)}</td><td class="${tone(gain-loss)}">${signed(gain-loss)}</td></tr>`;
    }).join('')}</tbody>
  </table>`;
}

function dataset(item,device){
  const {title,target,n,users,classes,delta,note,modes,split}=item;
  const rows=[['base','无个人记忆'],['fixed',device?'V4':'固定门槛'],['adaptive','自适应']];
  if(!device&&modes.always)rows.push(['always','强制用记忆']);
  const {changed,gain,loss,ci}=delta;
  const net=gain-loss;
  const effect=net===0?'命中次数持平':`命中净${net>0?'增':'减'} ${count(Math.abs(net))} 次`;
  const meta=[esc(target),device?null:`${count(users)} 名用户`,classes?`${count(classes)} 类`:null,`${count(n)} 次预测`];
  const ciText=ci?`<small>按用户重采样的 95% 区间为 [${pp(ci[0])}, ${pp(ci[1])}] 个百分点${includesZero(ci)?'，包含 0':''}。</small>`:'';
  const excluded=item.id==='lsapp'&&split?.test>users?`留出集 ${count(split.test)} 人中有 ${count(split.test-users)} 人没有有效应用切换，计分用户为 ${count(users)} 人。`:'';
  return `<article${device?'':` id="public-${esc(item.id)}"`}>
    <h3>${esc(title)}</h3>
    <p class="meta">${meta.filter(Boolean).join('　·　')}</p>
    ${rates(item,rows,device)}
    <div class="delta">
      <p>自适应相对${device?' ':''}${rows[1][1]}，Top 1 <strong class="${tone(net)}">${pp(100*net/n)} 个百分点</strong></p>
      <p>改变首选 ${count(changed)} 次，纠正 ${count(gain)} 次，误改 ${count(loss)} 次，${effect}。</p>
      ${item.usersDelta?`<small>按用户看，${item.usersDelta.up} 人提升，${item.usersDelta.flat} 人持平，${item.usersDelta.down} 人下降。</small>`:''}
      ${ciText}
    </div>
    ${note||excluded?`<p class="note">${excluded}${esc(note||'')}</p>`:''}
    <details><summary>查看各方案相对无个人记忆的得失</summary>
      ${changes(item,rows)}
      ${item.vsAlways?`<p class="note">与有匹配就用记忆相比，自适应少误改 ${count(modes.always.loss-modes.adaptive.loss)} 次，也少纠正 ${count(modes.always.gain-modes.adaptive.gain)} 次。Top 1 变化 ${pp(100*(item.vsAlways.gain-item.vsAlways.loss)/n)} 个百分点。</p>`:''}
      ${split?`<p class="note">按用户划分，训练集 ${count(split.train)} 人，开发集 ${count(split.dev)} 人，留出集 ${count(split.test)} 人。</p>`:''}
    </details>
  </article>`;
}

function section(items,device){
  if(!items.length)return '';
  const optional=!device&&items.some(r=>r.modes.always);
  return `<section id="${device?'device':'public'}">
    <h2>${device?'真机历史回放':'公开留出集 · Top 1 命中率'}</h2>
    ${device?'':overview(items)}
    <p class="hint">${device?'同一批真机记录离线重放，对照原版 V4，单独计分。':'仅用行为序列预测，固定门槛沿用 V4 的频次条件。类别数为留出样本中实际出现的目标类别数。用户平均 Top 1 按人等权，排除无有效样本的用户。'}</p>
    ${optional?'<input type="checkbox" id="always"><label for="always">显示强制用记忆的结果（有匹配时）</label>':''}
    ${items.map(r=>dataset(r,device)).join('')}
  </section>`;
}

export function render(report){
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 1 · 个人记忆评测</title>
<style>
*{box-sizing:border-box}
:root{--ink:#182f42;--muted:#536a7b;--line:#dce6ed;--blue:#215ea0;--green:#087063;--red:#ad4926}
body{margin:0;background:#f4f7fa;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{width:min(904px,93%);margin:32px auto 60px;overflow-wrap:anywhere}
h1,h2,h3,p{margin:0}h1{font-size:clamp(22px,4vw,31px);line-height:1.3;margin:12px 0;text-wrap:balance}
h2{margin-top:28px;font-size:21px}h3{font-size:18px}
header{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;color:var(--blue);font-weight:700}
a,summary{color:var(--blue);font-weight:500;font-size:14px;text-underline-offset:3px;cursor:pointer}
summary:hover{text-decoration:underline}
.hint,.note,.meta,small,caption{color:var(--muted);font-size:13px}
.note,.hint{margin:6px 0}
input{vertical-align:middle;margin:0 6px 1px 0;accent-color:var(--blue)}
label{font-size:14px;cursor:pointer}
#always:not(:checked)~article .always{display:none}
article,.overview{background:white;border:1px solid var(--line);border-radius:14px;padding:18px 24px;margin:14px 0;break-inside:avoid}
article:target{border-color:var(--blue);scroll-margin:14px}
.overview{padding-block:9px}
.overview table{margin:0}
.overview th:first-child{width:40%}
.overview a{font-size:inherit;font-weight:600}
.overview small{display:inline-block;margin-left:12px;font-weight:400}
.overview sup{position:absolute;margin-left:2px}
.overview .note{margin-bottom:0}
article summary{margin-top:12px;font-size:13px}
table{width:100%;border-collapse:collapse;table-layout:fixed;margin:12px 0 0;text-align:center;font-size:14px}
caption{text-align:left;padding-bottom:6px}
th,td{padding:7px 8px}tr{border-bottom:1px solid #e5edf1}
tbody th,thead th:first-child{text-align:left}th:first-child{width:22%}
thead th{font-size:13px;color:var(--muted);font-weight:500}
.rates b{font-size:17px}.rates small{margin-left:10px;font-size:12px}
.track{width:88%;height:4px;margin:4px auto 1px;background:#e6edf2;border-radius:5px;overflow:hidden}
.track i{display:block;height:100%;background:#8da4b5;border-radius:5px}
.fixed i{background:var(--blue)}.adaptive i{background:var(--green)}
.adaptive{background:#f0f8f7}.adaptive b,.gain{color:var(--green)}.loss{color:var(--red)}
.delta{margin:14px 0 8px;font-size:14px;text-wrap:pretty}.delta strong{font-size:17px;white-space:nowrap}
.delta small{display:block;margin-top:3px}
@media(max-width:830px){
 .rates small,.overview small{display:block;margin:0}article{padding:15px 16px}
 .overview{padding-inline:16px}
 .rates b{font-size:16px}.track{width:95%}
}
@media(max-width:540px){
 main{margin:20px auto 38px}article{padding:13px 10px}
 th,td{padding:6px 2px}table,thead th,.rates small{font-size:12px}
 th:first-child{width:24%}
 .rates b{font-size:14px}
 .meta{font-size:12px}.rates thead th:last-child{white-space:normal;word-break:keep-all}
 .changes th:first-child{width:27%}
 .overview{padding:5px 10px}.overview small{font-size:11px}
 .overview span{display:block;font-size:11px}
}
@media(max-width:355px){
 .overview{padding-inline:6px}.overview th:first-child{width:41%}
 .overview a{font-size:11px}.overview span{font-size:10px}
}
@media print{
 body{background:white}main{width:100%;margin:0}header a,label,input{display:none}
}
</style></head>
<body><main>
<header><span>Agent 1　·　个人记忆评测</span><a href="joint.html">联合推理与历史误差 ↗</a>${report.device.length?'<a href="#device">真机历史回放 ↓</a>':''}</header>
<h1>个人记忆能改善下一步预测吗？</h1>
<details><summary>评测方法与计分口径</summary>
  <p class="note">${esc(report.protocol)}</p>
  <p class="note">Top 1 统计首选命中，Top 3 统计前三个候选中任一命中。首选从错误变为正确计为纠正，从正确变为错误计为误改。两次都未命中时，更换首选只计入改动次数。</p>
</details>
${section(report.public,false)}
${section(report.device,true)}
</main></body></html>`;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const data=JSON.parse(await readFile(new URL('archive/sequence/results.json',import.meta.url),'utf8'));
  const html=render(data);
  if(!process.argv.includes('--check'))await writeFile(new URL('report.html',import.meta.url),html,'utf8');
}
