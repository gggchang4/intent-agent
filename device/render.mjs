import { readdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('results/', import.meta.url);
const records = [];
const checks = JSON.parse(await readFile(new URL('evidence.json',import.meta.url),'utf8'));
const hasOutput = r => !r.error && !!r.output;
const executed = r => r?.id && r.title && r.source === 'HarmonyOS USB'
  && Array.isArray(r.frames) && r.frames.at(-1)?.current_view && r.gold?.action?.target_id
  && r.gold.task_type && r.gold.intent && r.audit?.receipt_id && r.audit.tap_at
  && typeof r.audit.verified === 'boolean' && r.scores
  && Number.isFinite(r.latency_ms) && Number.isFinite(r.audit.tree_ms)
  && (r.error || r.output === null || (Array.isArray(r.output?.next_actions) && r.output.next_actions.every(c => c?.type)));

for (const file of (await readdir(root)).filter(f => f.endsWith('.json')).sort()) {
  try {
    const r = JSON.parse(await readFile(new URL(encodeURIComponent(file), root), 'utf8'));
    if (!executed(r)) throw Error('缺少真机执行记录');
    records.push(r);
  } catch {
    console.warn('已跳过无效记录', file);
  }
}
records.sort((a,b) => Date.parse(a.started_at) - Date.parse(b.started_at));
const verified = records.filter(r => r.audit.verified);
const returned = verified.filter(hasOutput);
const failed = records.filter(r => !hasOutput(r));
const isClock = r => r.frames.at(-1).session === 'usb-clock';
const main = verified.filter(r => !isClock(r));
const clock = verified.filter(isClock);
const number = r => String(r.id).match(/^\d+/)?.[0] ?? String(records.indexOf(r)+1).padStart(2,'0');
const hit = (rows, key) => rows.filter(r => hasOutput(r) && r.scores[key] === true).length;
const rate = (rows, key) => `${hit(rows,key)} / ${rows.length}`;
const late = returned.filter(r => !r.audit.predicted_before_tap);
const fallback = clock.filter(r => hasOutput(r) && r.output.current_task?.task_type === 'other'
  && r.output.user_intents?.[0]?.intent_type === 'other');
const routes = returned.filter(r => r.gold.action.label === '路线'
  && r.gold.intent === 'check_route' && r.output.next_tasks?.length === 0);
const link = r => `<a href="#sample-${number(r)}">#${number(r)}</a>`;
const labels = {
  clock_browse:'浏览时钟', explore_clock:'探索时钟功能',
  place_lookup:'查找地点', route_planning:'规划路线', group_chat:'群聊沟通', chat:'聊天',
  product_purchase:'购买商品', payment:'支付', video_watch:'观看视频', parcel_lookup:'查询快递',
  address_selection:'选择地址', join_meeting:'查看入会信息', video_call:'线上通话',
  share_location:'分享位置', check_route:'查询路线', call_store:'联系门店', select_address:'选择地址',
  purchase:'完成购买', watch_video:'观看视频', track_parcel:'追踪包裹', send_message:'发送消息',
  attend_meeting:'参加会议', other:'其他', tap:'点击', edit:'编辑', back:'返回', switch_app:'切换应用'
};
const esc = v => String(v ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const name = value => esc(Object.hasOwn(labels,value) ? labels[value] : value);
const ms = n => Number.isFinite(n) ? n + ' ms' : '—';
function median(values) {
  if (!values.length) return '—';
  const v = values.sort((a,b) => a-b);
  return ms((v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2);
}
function metric(label,key) {
  const n = main.length, count = hit(main,key);
  const percent = n ? Math.round(100*count/n)+'%' : '—';
  return `<div>${label}<strong>${percent}</strong><small>${count} / ${n}</small></div>`;
}
const json = (title,obj) => `<details><summary>${title}</summary><pre>${esc(JSON.stringify(obj,null,2))}</pre></details>`;
function action(a) {
  return `${name(a.type)} ${esc(a.label ?? '')} <small>${esc(a.target_id ?? '')}</small>`;
}
function sample(r) {
  const {audit:a,gold:g,scores:s} = r, out = hasOutput(r) ? r.output : null;
  const proof = checks.find(e=>e.id===r.id&&e.receipt_id===a.receipt_id&&e.frame_sha256===a.input_hash);
  const view = r.frames.at(-1).current_view;
  const choices = out?.next_actions.slice(0,3) ?? [];
  const lead = !out ? '接口错误' : a.predicted_before_tap ? '提前 '+ms(a.lead_ms) : '晚于发起点击 '+ms(-a.lead_ms);
  const status = !a.verified ? '未确认' : !out ? '接口错误' : s.on_time ? 'Top 1 及时命中'
    : !choices.length ? '未给出操作' : s.action ? 'Top 1 命中，返回晚' : s.action_top3 ? '第 '+a.rank+' 位命中' : 'Top 3 未命中';
  const compare = (label,truth,pred,matched) => `<div class="line"><b>${label}</b>
    <span>${name(truth)}</span><span class="${out && a.verified && !isClock(r) ? matched?'good':'miss' : ''}">${name(pred)}${isClock(r) && pred==='other'?'（回退）':''}</span></div>`;
  return `<article id="sample-${number(r)}">
    <header><h2><small>#${number(r)}${isClock(r)?' · 词表外':''}</small> ${esc(r.title)}</h2>
    <b class="${!a.verified||!out?'':s.on_time?'good':'miss'}">${status}</b></header>
    <p>${esc(view.page)} · ${esc(a.candidate_count)} 个候选控件 · 采集 ${ms(a.tree_ms)} · ${out?'推理':'请求'} ${ms(r.latency_ms)} · 等待 ${ms(g.observed_delay_ms)} · ${lead}</p>
    <div class="line head"><span></span><span>脚本标签与点击</span><span>Agent 1 预测</span></div>
    ${compare('任务',g.task_type,out?.current_task?.task_type,s.task)}
    ${compare('意图',g.intent,out?.user_intents?.[0]?.intent_type,s.intent)}
    <div class="line"><b>操作</b><span>${action(g.action)}<br><small>${esc(g.action.region)}</small></span>
    <span>${choices.map((c,i)=>`<span class="${a.verified && a.rank===i+1?'good':''}">${i+1}. ${action(c)}</span>`).join('<br>') || (out?'无候选':'—')}</span></div>
    ${out ? `<p class="summary">${esc(out.summary ?? out.current_task?.goal)}</p>` : ''}
    <p><b>${proof?'HDC 已核验':a.verified?'已确认':'未确认，预期变化'}</b>　${esc(proof?.postcondition ?? a.verification)}
    ${a.recheck && !proof ? `<br>复核　${esc(a.recheck.note)}` : ''}
    ${['05-bili-sort','06-bili-play'].includes(r.id) ? `<br>复核　候选中混入同一视频的播放量、作者等重复信息行，评分保留当时的输入。${r.id==='06-bili-play'?'已通过 HDC 核实实际点击的视频标题与首选预测一致。':''}` : ''}</p>
    ${json('输入 · '+r.frames.length+' 帧语义轨迹',{frames:r.frames,memory:r.memory ?? []})}
    ${out ? json('输出 · '+esc(r.model ?? 'Agent 1'),out) : '<p class="miss">接口未返回有效预测。</p>'}
    ${proof ? json('核验 · 点击回执与页面变化',proof) : ''}
  </article>`;
}

const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent 1 · 真机预测验证</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f6f8;color:#183245;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main{width:min(1020px,94%);margin:40px auto}p{margin:10px 0;color:#526779}h1,h2{margin:0}h1{font-size:30px}h2{font-size:19px}
small,.head{color:#617687;font-size:13px;font-weight:400}article,.metrics{border:1px solid #dde6ea;background:white;border-radius:14px;padding:22px;margin:18px 0}
.metrics{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;color:#526779}
strong{display:block;font-size:29px;color:#113a51}header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
.line{display:grid;grid-template-columns:12% 37% 51%;padding:7px;border-bottom:1px solid #e7edef;overflow-wrap:anywhere}
.head{background:#f4f8fa}.good{color:#067360}.miss{color:#a14713}.summary{color:#183245}
summary{cursor:pointer;padding:4px 0;color:#1364a3}pre{background:#142d40;color:#e6f1fa;white-space:pre-wrap;overflow-wrap:anywhere;max-height:480px;overflow:auto;padding:16px;border-radius:8px;font:13px/1.55 monospace}
a{color:#09629a;text-underline-offset:3px}code{font-size:.95em}h1{margin-bottom:16px}h2 small{white-space:nowrap}
.metrics{margin:9px 0 15px;text-align:center;padding:17px 12px}.metrics div:last-child strong{color:#067360}
.panels{display:grid;grid-template-columns:1fr 1fr;gap:15px}.panels section{background:white;padding:18px 22px;border-radius:14px;border:1px solid #dde6ea}
.panels p{margin:6px 0 0}.panels b{color:#183245}.insight{border-left:4px solid #147780;padding:6px 15px;color:#183245;margin:17px 0}
.method{margin-bottom:20px}article{scroll-margin:15px}article:target{border-color:#147780}
@media(max-width:740px){main{margin:16px auto}.metrics{grid-template-columns:repeat(2,1fr)}.metrics div:last-child{grid-column:1/-1;display:flex;justify-content:center;gap:12px;align-items:center;border-top:1px solid #e7edef;padding-top:10px}
.panels{grid-template-columns:1fr;gap:10px}.panels section,article,.metrics{padding:13px}body{font-size:14px}.line{grid-template-columns:16% 35% 49%;padding:6px 0}.line span{padding-right:3px}h1{font-size:25px}h2{font-size:17px}strong{font-size:24px}}
</style>
<main><small>2026.12.16　·　PLR-AL30　·　HarmonyOS 6.1　·　USB / HDC　·　${esc([...new Set(records.map(r=>r.model).filter(Boolean))].join(' / '))}</small>
<h1>Agent 1 真机预测验证</h1>
<header><h2>主组 · ${esc([...new Set(main.map(r=>r.frames.at(-1).current_view.app))].join('、'))}</h2><small>${main.length} 次已确认点击</small></header>
<section class="metrics">
${metric('当前任务','task')}${metric('首选意图','intent')}${metric('点击 Top 1','action')}${metric('点击 Top 3','action_top3')}${metric('及时 Top 1','on_time')}
</section>
<div class="panels">
<section>
<h2>全部点击 <small>· ${verified.length} 次</small></h2>
<p>Top 1 <b>${rate(verified,'action')}</b>　Top 3 <b>${rate(verified,'action_top3')}</b>　及时 Top 1 <b>${rate(verified,'on_time')}</b></p>
<p>${late.length} 次返回晚于发起点击，其中 ${hit(late,'action')} 次 Top 1 命中。</p>
<p>耗时中位数　采集 <b>${median(verified.map(r=>r.audit.tree_ms))}</b> · 推理 <b>${median(returned.map(r=>r.latency_ms))}</b></p>
</section>
${clock.length ? `<section>
<h2>词表外 · 时钟 <small>· ${clock.length} 次</small></h2>
<p>任务与意图均回退到 <code>other</code> <b>${fallback.length} / ${clock.length}</b></p>
<p>点击 Top 1 <b>${rate(clock,'action')}</b>　及时 Top 1 <b>${rate(clock,'on_time')}</b></p>
<p>时钟标签超出当前词表，单独考察回退和点击预测。</p>
</section>` : ''}
</div>
${routes.length ? `<p class="insight"><b>任务切换</b>　${routes.map(r=>link(r)+' 的“路线”排在第 '+(r.audit.rank ?? '—')+' 位').join('，')}。实际均进入路线规划，模型均未预告任务切换（<code>next_tasks</code> 为空）。</p>` : ''}
<p><b>时延</b>　“及时”从发起推理算到脚本发起点击，未包括采集。按每条记录的采集与推理用时相加，只有 ${returned.filter(r=>r.audit.tree_ms+r.latency_ms<=2000).length} / ${returned.length} 次能在 2 秒内完成两步。此估算包含 USB 工具开销，未测端侧常驻服务。</p>
<p>半自动脚本提供任务和意图标签，未采集真人意图，结果无法代表无提示的自然行为。</p>
<details class="method"><summary>输入与评分口径</summary>
<p>页面名称和候选控件由人工适配的白名单规则从控件树构建。模型只接收本次点击前的会话轨迹，未提供脚本预设目标、个人历史或长期记忆。</p>
<p>四段脚本分别覆盖景点详情查路线、视频搜索与排序、时钟标签切换、从搜索建议直接查路线。同一段中的点击有关联。脚本从发起推理起预设等待 0.8 至 2.2 秒，独立发起点击，随后回读页面。</p>
<p>任务阶段未单独计分。主组的搜索建议、视频列表和交通方案均被标为 results，景点详情被标为 details。时钟页均为 other。</p>
<p>任务与首选意图按类别匹配。点击须匹配应用、页面、对象与控件。提前量为发起点击时间减去推理返回时间，不包含手机响应耗时。</p>
<p>只统计页面变化已确认的样本，接口错误按未命中计。推理耗时按 ${returned.length} 次有效返回计算。</p></details>
<header><h2>逐次验证</h2><small>已确认 ${verified.length} / ${records.length} 次 · 接口错误 ${failed.length} 次</small></header>
${records.map(sample).join('')}
</main></html>`;
if (!process.argv.includes('--check')) await writeFile(new URL('report.html',import.meta.url),html);
console.log('真机样本',records.length,'已确认',verified.length,'接口错误',failed.length);

