const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const count=n=>n.toLocaleString('en-US');
const rate=(hits,n)=>(100*hits/n).toFixed(2)+'%';
const sign=n=>n>0?'+':n<0?'−':'';
const tone=n=>n>0?'gain':n<0?'loss':'';
const signed=n=>sign(n)+count(Math.abs(n));
const pp=n=>sign(n)+(n!==0&&Math.abs(n)<.005?Math.abs(n).toPrecision(2):Math.abs(n).toFixed(2));
const net=({gain,loss})=>gain-loss;

function priorExperiment({n,groups,oldCurrent,current,oldNext,next,currentOnly,transitions,oldTop3,top3},title){
  const total={label:'合计',n,changed:0,gain:0,loss:0};
  for(const g of groups)for(const field of ['changed','gain','loss'])total[field]+=g[field];
  const result=(label,before,after)=>`<div>
    <small>${label} Top 1</small>
    <p>${rate(before,n)} → <strong>${rate(after,n)}</strong>
    <b class="${tone(after-before)}">${after===before?'持平':signed(after-before)+' 次'}</b></p>
  </div>`;
  const row=g=>`<tr${g.key==='corrected'?' class="highlight"':''}>
    <th scope="row">${esc(g.label)}</th><td>${count(g.n)}</td><td>${count(g.changed)}</td>
    <td>${count(g.gain)}</td><td>${count(g.loss)}</td><td class="${tone(net(g))}"><b>${signed(net(g))}</b></td>
  </tr>`;
  const fixed=groups.find(g=>g.key==='corrected');
  const {stay,switch:sw}=transitions;
  return `<section>
    <h2>上轮 · ${esc(title)} <small>${count(n)} 次预测</small></h2>
    <div class="pair">${result('当前识别',oldCurrent,current)}${result('下一步',oldNext,next)}</div>
    <table class="groups" aria-label="按当前识别结果统计下一步的首选变化">
      <thead><tr><th scope="col" rowspan="2">当前识别</th><th scope="col" rowspan="2">样本数</th>
        <th scope="colgroup" colspan="4">下一步首选（次）</th></tr>
        <tr><th scope="col">改动</th><th scope="col">纠正</th><th scope="col">误改</th><th scope="col">净命中</th></tr></thead>
      <tbody>${groups.map(row).join('')}</tbody><tfoot>${row(total)}</tfoot>
    </table>
    <p class="explain">当前识别纠正的 ${count(fixed.n)} 次中，${count(fixed.n-fixed.changed)} 次下一步首选不变，${count(fixed.changed-fixed.gain-fixed.loss)} 次换了首选仍未命中。${net(total)===0?
      `全部样本中，下一步纠正和误改各 ${count(total.gain)} 次，彼此抵消。`:
      `全部样本中，下一步净命中变化为 ${signed(net(total))} 次。`}</p>
    <p class="explain"><strong>为什么没有传递到首选？</strong> 模型用多个候选的分数加权检索历史转移。即使当前首选改变，不同候选也可能指向同一后续类别。固定旧历史和转移参数，只换入新的当前分数，下一步命中从 ${currentOnly.before} 次变为 ${currentOnly.after} 次。</p>
    <p class="note">上轮完整调整后，下一步类别延续时净变化 ${signed(net(stay))} 次，换类时 ${signed(net(sw))} 次。Top 3 命中率从 ${rate(oldTop3,n)} 变为 ${rate(top3,n)}。</p>
  </section>`;
}

function overview(datasets){
  const rows=datasets.map(({title,n,modes,delta},index)=>{
    const {before,after}=modes;
    const {ci}=delta,diff=after.top1-before.top1;
    const score=hits=>`<td><b>${rate(hits,n)}</b><small>${count(hits)} 次</small></td>`;
    return `<tr>
      <th scope="row"><a href="#data-${index}">${esc(title)}</a><small>${count(n)} 次预测</small></th>
      ${score(before.top1)}${score(after.top1)}
      <td class="${tone(diff)}"><b>${pp(100*diff/n)}</b><small>${signed(diff)} 次</small></td>
      <td>${ci?`[${pp(ci[0])}, ${pp(ci[1])}]`:'—'}</td>
    </tr>`;
  });
  return `<section>
    <h2>本轮 · 下一步 Top 1 <small>留出集对照</small></h2>
    <p class="explain">保留原有类别转移，加入用户近期的类别分布和从当前应用出发的后续分布。三路分数在取前三名之前合并，结果不回写当前识别。</p>
    <table class="overview" aria-label="本轮下一步 Top 1 对照">
      <thead><tr><th scope="col">数据集</th><th scope="col">优化前</th><th scope="col">优化后</th>
        <th scope="col">变化</th><th scope="col">95% 区间</th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    <p class="note">变化和区间以百分点计。变化按同一批预测的命中次数计算。</p>
  </section>`;
}

function comparison(label,before,after,n){
  const diff=(after-before)*100/n;
  return `<tr><th scope="row">${label}</th><td>${rate(before,n)}</td><td>${rate(after,n)}</td>
    <td class="${tone(diff)}">${pp(diff)}</td></tr>`;
}

function dataset({title,target,n,users,modes,delta,note,dev,cv,transitions},index){
  const {before,after}=modes;
  const {changed,gain,loss,up,down}=delta;
  const metric=(name,k)=>comparison(name,before[k],after[k],k==='macro'?1:n);
  const validation=(name,row)=>comparison(`${name}<small>${count(row.n)} 次</small>`,row.before,row.after,row.n);
  const {stay,switch:sw}=transitions;
  const header=label=>`<thead><tr><th scope="col">${label}</th><th scope="col">优化前</th>
    <th scope="col">优化后</th><th scope="col">变化<span>（百分点）</span></th></tr></thead>`;
  return `<section id="data-${index}">
    <h2>${esc(title)} <small>${esc(target)}　·　${count(users)} 名用户</small></h2>
    ${note?`<p class="note">${esc(note)}</p>`:''}
    <table class="metrics" aria-label="识别和预测命中率">
      ${header('指标')}<tbody>
        ${metric('当前识别 Top 1','current')}
        ${metric('下一步 Top 1','top1')}
        ${metric('下一步 Top 3','top3')}
        ${metric('下一步 Top 1<small>用户等权</small>','macro')}
      </tbody>
    </table>
    <p class="explain">下一步首选改动 ${count(changed)} 次，纠正 ${count(gain)} 次，误改 ${count(loss)} 次。按用户看，${count(up)} 人提升，${count(users-up-down)} 人持平，${count(down)} 人下降。</p>
    <p class="explain"><strong>换类</strong>　${rate(sw.before,sw.n)} → ${rate(sw.after,sw.n)}（${signed(net(sw))} 次）　<strong>延续</strong>　${rate(stay.before,stay.n)} → ${rate(stay.after,stay.n)}（${signed(net(stay))} 次）</p>
    <details><summary>分开验证两路信号</summary>
      <p class="note">保留原转移和各自的权重，单独增加一路信号。按真实类别划分的延续和换类只用于事后分析。</p>
      <table class="metrics">${header('相对原模型')}<tbody>
        ${comparison('只加近期分布',before.top1,modes.recent.top1,n)}
        ${comparison('只加应用转移',before.top1,modes.app.top1,n)}
        ${comparison('两者都加',before.top1,after.top1,n)}
      </tbody></table>
    </details>
    <details><summary>开发集和交叉验证的下一步 Top 1</summary>
      <table class="metrics" aria-label="开发和验证阶段命中率">
        ${header('验证方式')}<tbody>${validation('开发集',dev)}${validation('交叉验证',cv)}</tbody>
      </table>
    </details>
  </section>`;
}

export function renderNext({protocol,diagnosis,datasets}){
  const rr=datasets.find(item=>item.id==='act2');
  const flat=diagnosis.current>diagnosis.oldCurrent&&diagnosis.next===diagnosis.oldNext;
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 1 · 下一步预测评测</title>
<style>
*{box-sizing:border-box}
:root{--ink:#182f42;--muted:#536a7b;--line:#dce6ed;--blue:#215ea0;--green:#087063;--red:#ad4926}
body{margin:0;background:#f4f7fa;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{width:min(904px,93%);margin:28px auto 60px}
header{color:var(--blue);font-weight:700}
p,h1,h2{margin:0;overflow-wrap:anywhere;text-wrap:pretty}
h1{font-size:clamp(20px,4vw,30px);margin:10px 0 16px;line-height:1.3;text-wrap:balance}
h1 span{display:inline-block}
h2{font-size:18px}h2 small{display:inline-block;margin-left:8px}
section{background:#fff;padding:16px 22px;border:1px solid var(--line);border-radius:14px;margin:14px 0;scroll-margin:12px}
section:target{border-color:var(--blue)}
small,.note{font-weight:400;font-size:13px;color:var(--muted)}
.note,.explain{margin-top:9px}.explain{font-size:14px}
a,summary{color:var(--blue);cursor:pointer;text-underline-offset:3px}
summary{font-size:14px}summary:hover{text-decoration:underline}
section details{margin-top:10px}
.gain{color:var(--green)}.loss{color:var(--red)}
.pair{margin-top:12px;display:grid;grid-template-columns:1fr 1fr;background:#f4f7fa;border-radius:8px}
.pair div{padding:9px 16px}.pair div+div{border-left:1px solid var(--line)}
.pair strong{font-size:20px}.pair b{font-size:14px;margin-left:10px}
table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:10px;font-size:14px;text-align:center}
tr{border-bottom:1px solid #e5edf1}
th,td{padding:6px 4px}thead th{color:var(--muted);font-weight:500;font-size:13px}
tbody th,tfoot th,thead tr:first-child th:first-child{text-align:left;overflow-wrap:anywhere}
th:first-child{width:24%}
.groups thead th{padding-block:3px}
.highlight{background:#edf4fb}tfoot{font-weight:650}
.overview small,.metrics small{display:block}
.overview b{font-size:18px}.overview td:last-child{text-wrap:balance}
.overview th:first-child{width:26%}.overview th:last-child{width:22%}
.overview td:nth-child(3),.metrics tbody tr:nth-child(2){background:#f0f8f7}
.metrics th:first-child{width:34%}.metrics small{display:inline-block;margin-left:10px}
@media(max-width:660px){
 main{margin:18px auto 36px}section{padding:13px 10px}
 h2{font-size:16px}h2 small{font-size:12px;margin-left:4px}
 .pair div{padding:6px 9px}.pair p,.pair small{font-size:12px}
 .pair strong{font-size:15px}.pair b{font-size:12px;display:block;margin-left:0}
 table,thead th,.overview small{font-size:12px}th,td{padding:6px 2px}
 .overview b{font-size:13px}.overview th:first-child{width:28%}
 .metrics th span,.metrics small{display:block;margin-left:0}
 .note,.explain,summary{font-size:13px}
}
@media(max-width:420px){
 section{padding-inline:8px}.pair div{padding-inline:5px}.pair strong{font-size:13px}
 .overview b,table,thead th,.overview small,.metrics small{font-size:11px}
 .overview th:first-child{width:31%}.overview th:last-child{width:19%}
}
@media print{
 body{background:white}main{width:100%;margin:0}section{break-inside:avoid}
}
</style></head>
<body><main>
<header>Agent 1　·　下一步预测评测　<a href="joint.html">上轮联合推理</a></header>
<h1>${flat?'<span>当前识别更准，</span><span>下一步为何持平？</span>':'当前识别与下一步预测'}</h1>
${priorExperiment(diagnosis,rr?.title??'Act2Intention · RR')}
${overview(datasets)}
<details><summary>评测方法</summary><p class="note">${esc(protocol)}</p>
  <p class="note">Top 1 统计首选命中，Top 3 统计前三项中任一命中。净命中为纠正次数减去误改次数。用户等权的结果先按人计算命中率，再取平均。</p>
  <p class="note">近期分布累积截至当前记录的前四项识别分数，每经过 30 条记录权重减半。应用转移用训练人群的分布平滑个人估计。本页预测公开数据的下一条采样记录，不涉及手机端的按钮操作。</p>
</details>
${datasets.map(dataset).join('')}
</main></body></html>`;
}
