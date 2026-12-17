// The same markup is used by the local file and the script-free demo route.
const escapeHtml=text=>String(text).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
const count=n=>n.toLocaleString('en-US');
const pct=fraction=>(100*fraction).toFixed(2)+'%';
const tone=value=>value>0?'gain':value<0?'loss':'';
const signed=value=>(value>0?'+':value<0?'−':'')+
  (value!==0&&Math.abs(value)<0.005?Math.abs(value).toPrecision(2):Math.abs(value).toFixed(2));
const includesZero=ci=>ci&&ci[0]<=0&&ci[1]>=0;
const change=({gain,loss},n)=>100*(gain-loss)/n;

const comparisons=[
  ['current','V5','当前改用模型','oracle','teacher'],
  ['history','V5','过去改用模型','teacher','hard'],
  ['jointCurrent','联合','当前改用模型','jointOracle','jointTeacher'],
  ['jointHistory','联合','过去改用模型','jointTeacher','joint'],
  ['upgrade','模型标签','V5 改为联合','hard','joint'],
  ['personal','联合','开启个人记忆','noMemory','joint'],
  ['revision','联合','本轮调整','previous','joint']
];
const overviewColumns=comparisons.filter(([key])=>['jointHistory','personal','revision'].includes(key));

function revisionSummary(datasets){
  const rows=datasets.map(({title,n,modes,delta},i)=>{
    const cell=k=>{
      const before=modes.previous[k],now=modes.joint[k];
      const diff=now-before;
      return `<td><b class="${tone(diff)}">${pct(now/n)}</b><small>${diff===0?'持平':'原 '+pct(before/n)+' · '+signed(100*diff/n)}</small></td>`;
    };
    return `<tr><th scope="row"><a href="#set-${i}">${escapeHtml(title)}</a><small>${count(n)} 次预测</small></th>${cell('current')}${cell('top1')}${cell('top3')}</tr>`;
  });
  return `<section class="overview revision"><h2>本轮调整 <span>与上一版联合推理比较</span></h2>
    <table aria-label="本轮优化效果"><thead><tr><th scope="col">留出集</th><th scope="col">当前识别</th><th scope="col">下一步 Top 1</th><th scope="col">下一步 Top 3</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>
    <p class="note">历史和当前均由模型识别。变化按原始命中次数换算为百分点。</p></section>`;
}

function overview(datasets){
  const rows=datasets.map(({title,target,n,modes,delta},i)=>{
    const columns=overviewColumns.map(([key,,,before,after])=>{
      const diff=change(delta[key],n);
      return `<td><b class="${tone(diff)}">${signed(diff)}</b>${includesZero(delta[key].ci)?'<sup>*</sup>':''}
        <small>${pct(modes[before].top1/n)} → ${pct(modes[after].top1/n)}</small></td>`;
    }).join('');
    return `<tr><th scope="row"><a href="#set-${i}">${escapeHtml(title)}</a><small>${escapeHtml(target)}</small></th>${columns}</tr>`;
  });
  const star=datasets.some(d=>overviewColumns.some(([key])=>includesZero(d.delta[key].ci)));
  return `<section class="overview">
    <h2>下一步 Top 1 变化 <span>单位为百分点</span></h2>
    <table aria-label="各数据集下一步 Top 1 变化">
      <thead><tr><th scope="col">留出集</th><th scope="col">历史改用 <span>模型估计</span></th>
        <th scope="col">开启 <span>个人记忆</span></th><th scope="col">本轮 <span>参数调整</span></th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    <p class="note">第一列只替换历史标签来源。第二列比较同一模型关闭和开启个人转移记忆的差异。最后一列比较调整前后的联合推理。</p>
    ${star?'<small>* 变化的 95% 区间包含 0。</small>':''}
  </section>`;
}

function scores({modes,n}){
  const hit=value=>`<td><b>${pct(value/n)}</b><small>${count(value)} 次</small></td>`;
  const groups=[['V5',['oracle','teacher','hard']],['联合推理',['jointOracle','jointTeacher','joint']],['对照 · 当前与历史均由模型识别',['previous','noMemory','independent']]];
  const labels={previous:'上一版联合',noMemory:'无个人记忆',independent:'关闭识别反馈'};
  return `<table class="scores" aria-label="当前识别与下一步预测命中率">
    <thead><tr><th scope="col" rowspan="2">过去 / 当前</th><th scope="col">当前识别</th>
      <th scope="colgroup" colspan="3">下一步预测</th></tr>
      <tr><th scope="col">Top 1</th><th scope="col">Top 1</th><th scope="col">Top 3</th><th scope="col">用户平均 Top&nbsp;1</th></tr></thead>
    ${groups.map(([name,keys])=>`<tbody>
      <tr class="method"><th scope="rowgroup" colspan="5">${name}</th></tr>
      ${keys.map((key,i)=>{
        const m=modes[key];
        return `<tr class="${key==='hard'||key==='joint'?'model':''}">
          <th scope="row">${labels[key]??['真值 / 真值','真值 / 模型','模型 / 模型'][i]}</th>
          ${key==='oracle'||key==='jointOracle'?'<td>—</td>':hit(m.current)}
          ${hit(m.top1)}${hit(m.top3)}<td>${pct(m.macro)}</td>
        </tr>`;
      }).join('')}
    </tbody>`).join('')}
  </table>`;
}

function breakdown({n,delta}){
  const rows=comparisons.map(([key,method,condition])=>{
    const d=delta[key],value=change(d,n);
    const ci=d.ci?`[${signed(d.ci[0])}, ${signed(d.ci[1])}]`:'—';
    return `<tr><th scope="row">${method}<span>${condition}</span></th><td class="${tone(value)}"><b>${signed(value)}</b></td>
      <td>${count(d.gain)}</td><td>${count(d.loss)}</td><td>${ci}</td></tr>`;
  });
  return `<h3>下一步首选的得失</h3>
    <table class="errors" aria-label="下一步 Top 1 误差拆解">
      <thead><tr><th scope="col">对照条件</th><th scope="col">变化</th>
        <th scope="col">纠正</th><th scope="col">误改</th><th scope="col">95% 区间</th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    <p class="note">当前改用模型时，过去标签均为真值。过去改用模型时，当前标签均由模型识别。变化和区间以百分点计，纠正和误改按次数计。</p>`;
}

function impulseTable(rows){
  if(!rows?.[0]?.n)return '';
  const cells=({changed,gain,loss})=>{
    const net=gain-loss;
    return `<td>${count(changed)}</td><td class="${tone(net)}">${net>0?'+':net<0?'−':''}${count(Math.abs(net))}</td>`;
  };
  return `<h4>一次识别错误对后续预测的影响</h4>
    <p class="note">逐条回放两种方法都误判的 ${count(rows[0].n)} 条记录，每次仅保留该次错误。对照各自使用真实历史时的预测，净命中为纠正次数减去误改次数。</p>
    <table class="paired impulse" aria-label="单次识别错误对后续预测的影响">
      <thead><tr><th scope="col" rowspan="2">后续记录</th>
        <th scope="colgroup" colspan="2">V5</th><th scope="colgroup" colspan="2">联合推理</th></tr>
        <tr><th scope="col">改首选</th><th scope="col">净命中</th><th scope="col">改首选</th><th scope="col">净命中</th></tr></thead>
      <tbody>${rows.map(r=>`<tr><th scope="row">第 ${count(r.h)} 条</th>${cells(r.hard)}${cells(r.joint)}</tr>`).join('')}</tbody>
    </table>`;
}

function historyDetails({n,delta,impulse}){
  const netHits=({gain,loss})=>{
    const net=gain-loss;
    return net===0?'命中次数持平':`<b class="${tone(net)}">${net>0?'多':'少'}命中 ${count(Math.abs(net))} 次</b>`;
  };
  return `<details class="history"><summary>拆开看历史影响</summary>
    <p><b>当前识别</b>　联合推理用估计历史重算当前候选概率，检索仍用真实历史。当前 Top 1 变化 ${signed(change(delta.recognitionHistory,n))} 个百分点，下一步${netHits(delta.jointRecognition)}。</p>
    <p><b>历史检索</b>　固定这组候选概率，再把检索用的历史换成模型估计值，下一步${netHits(delta.jointRetrieval)}。两步合计${netHits(delta.jointHistory)}（${signed(change(delta.jointHistory,n))} 个百分点）。</p>
    <p><b>交换顺序</b>　先只换检索历史，下一步${netHits(delta.retrievalFirst)}。再重算当前识别，下一步${netHits(delta.recognitionLast)}。两步的贡献可能随顺序变化，总差保持一致。</p>
    ${impulseTable(impulse)}
  </details>`;
}

function depthTable(rows){
  const zero=rows.find(r=>r.k===0);
  if(!zero?.n)return '';
  const diff=(r,key)=>100*(r[key]-zero[key])/zero.n;
  const scale=Math.max(1,...rows.flatMap(r=>['hard','joint'].map(key=>Math.abs(diff(r,key)))));
  const cells=(row,key)=>{
    const value=diff(row,key);
    const bar=`<i style="width:${(50*Math.abs(value)/scale).toFixed(2)}%"></i>`;
    return `<td>${pct(row[key]/row.n)}</td><td class="${tone(value)}"><span class="value">${row.k===0?'—':signed(value)}</span>
      <span class="track" aria-hidden="true">${bar}</span></td>`;
  };
  return `<h3>替换最近的历史标签</h3>
    <p class="note">仅比较已有至少 50 条记录的 ${count(zero.n)} 个预测时点。当前标签始终由模型识别。替换 k 条表示最近 k 条历史采用模型识别的标签，更早的历史保留真值。</p>
    <table class="paired depth" aria-label="替换不同条数的历史标签对下一步 Top 1 的影响">
      <thead><tr><th scope="col" rowspan="2">替换条数</th>
        <th scope="colgroup" colspan="2">V5</th><th scope="colgroup" colspan="2">联合推理</th></tr>
        <tr><th scope="col">Top 1</th><th scope="col">变化</th><th scope="col">Top 1</th><th scope="col">变化</th></tr></thead>
      <tbody>${rows.map(r=>`<tr><th scope="row">${r.k==='all'?'全部':count(r.k)}</th>${cells(r,'hard')}${cells(r,'joint')}</tr>`).join('')}</tbody>
    </table>
    <p class="note">变化均相对各自替换 0 条时的下一步 Top 1，以百分点计。</p>`;
}

function dataset(d,i){
  return `<section id="set-${i}">
    <h2>${escapeHtml(d.title)} <span>${escapeHtml(d.target)}</span></h2>
    <p class="meta">${count(d.users)} 名留出用户　·　${count(d.n)} 次预测</p>
    ${d.note?`<p class="note">${escapeHtml(d.note)}</p>`:''}
    ${scores(d)}
    ${breakdown(d)}
    ${historyDetails(d)}
    ${depthTable(d.depth)}
  </section>`;
}

export function renderJoint({protocol,datasets}){
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 1 · 联合推理评测</title>
<style>
*{box-sizing:border-box}
:root{--ink:#182f42;--muted:#536a7b;--line:#dce6ed;--blue:#215ea0;--green:#087063;--red:#ad4926}
body{margin:0;background:#f4f7fa;color:var(--ink);font:15px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{width:min(904px,93%);margin:32px auto 60px}
header{font-weight:700;color:var(--blue)}
h1,h2,h3,p{margin:0;text-wrap:pretty;overflow-wrap:anywhere}
h1{font-size:clamp(20px,4vw,31px);line-height:1.3;margin:12px 0 18px;text-wrap:balance}
h2{font-size:19px}h2 span{display:inline-block;margin-left:8px;font-size:14px;font-weight:500;color:var(--muted)}
h3{font-size:17px;margin-top:22px}
section{background:white;border:1px solid var(--line);border-radius:14px;padding:18px 24px;margin:14px 0;scroll-margin:12px}
section:target{border-color:var(--blue)}
a,summary{color:var(--blue);text-underline-offset:3px;cursor:pointer}
summary{font-size:14px}summary:hover{text-decoration:underline}
.note,.meta,small{color:var(--muted);font-size:13px}
.note{margin-top:8px}
table{width:100%;border-collapse:collapse;table-layout:fixed;margin:10px 0 0;text-align:center;font-size:14px}
th,td{padding:7px 5px}
tr{border-bottom:1px solid #e5edf1;break-inside:avoid}
tbody th,thead th:first-child[rowspan],.overview thead th:first-child,.errors thead th:first-child{text-align:left}
th:first-child{width:22%}
thead th{font-size:13px;color:var(--muted);font-weight:500}
thead tr+tr th{padding-block:3px}
.overview th:first-child{width:30%;overflow-wrap:anywhere}
.overview:not(.revision) th:nth-child(3),.overview:not(.revision) td:nth-child(3){background:#f0f8f7}
.overview small{display:block;font-weight:400}
.overview b{font-size:20px}.overview sup{position:absolute;margin-left:2px}
.overview>small{margin-top:3px}
.gain{color:var(--green)}.loss{color:var(--red)}
.method{background:#ebf3fa;color:var(--blue)}
.method th{font-size:13px;padding:4px 6px}
.scores .model td:nth-child(3){background:#f0f8f7;color:var(--green)}
.scores small{font-size:12px;font-weight:400;display:inline-block;margin-left:8px}
.errors th:first-child{width:31%}.errors th:last-child{width:24%}
.errors th span:before{content:" · "}
.history{margin-top:12px;font-size:14px}.history summary{font-weight:600}
.history p{margin-top:8px}.history b{white-space:nowrap}.history h4{font-size:15px;margin:16px 0 0}
.paired th:first-child{width:15%}
.paired .value{display:inline-block;width:4.8em;text-align:right}
.paired td:nth-child(4),.paired thead th:last-child[colspan],.paired thead tr+tr th:nth-child(3){border-left:1px solid var(--line)}
.track{display:inline-block;position:relative;background:#edf2f6;height:6px;width:45%;margin-left:8px;vertical-align:middle}
.track:before{content:"";position:absolute;left:50%;top:-2px;height:10px;width:1px;background:#9babb9}
.track i{display:block;position:absolute;background:currentColor;height:100%;left:50%}
.loss .track i{left:auto;right:50%}
@media(max-width:820px){
 .scores small,.overview thead span{display:block;margin:0}
 .paired .value{width:auto;text-align:center}
 .track{display:block;width:90%;margin:4px auto 1px}
}
@media(max-width:680px){
 main{margin:20px auto 40px}section{padding:13px 10px}
 h2{font-size:17px}h2 span{font-size:13px}h3{font-size:16px}
 table,thead th{font-size:12px}th,td{padding:6px 2px}
 .scores small,.overview small{font-size:11px}
 .overview td small{margin:auto;max-width:65px}.overview b{font-size:16px}
 .scores th:first-child{width:24%}.errors th:first-child{width:29%}
 .errors th:last-child{width:25%}.errors td{text-wrap:balance}
 .errors th span{display:block}.errors th span:before{content:""}
}
@media(max-width:400px){
 section{padding-inline:8px}h2 span{margin-left:3px}
 .overview th:first-child{width:33%}.overview b{font-size:14px}
 table,thead th{font-size:11px}.scores small{font-size:10px}
 .paired th:first-child{width:18%}
}
@media print{
 body{background:white}main{width:100%;margin:0}table{break-inside:avoid}
 h2,h3,.note{break-after:avoid}
}
</style></head><body><main>
<header>Agent 1　·　联合推理评测　<a href="next.html">下一步预测优化 →</a></header>
<h1>当前识别与下一步预测</h1>
${revisionSummary(datasets)}
${overview(datasets)}
<details>
  <summary>评测方法与计分口径</summary>
  <p class="note">${escapeHtml(protocol)}</p>
  <p class="note">当前指预测时点的记录，过去指更早的记录。已知当前真值时不计当前识别率。下一步 Top 1 统计首选命中，Top 3 统计前三项中任一命中。用户平均 Top 1 按人等权。</p>
</details>
${datasets.map(dataset).join('')}
</main></body></html>`;
}
