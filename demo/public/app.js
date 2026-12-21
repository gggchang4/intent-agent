import {addedTasks,addedIntents,addedStages} from '../shared/semantic-labels.mjs';
import {rankingMode, semanticMode} from '../shared/options.mjs';
import {editorInput, fallbackMessage, readPrediction, selectModes} from './prediction-client.mjs';
const el = id => document.getElementById(id);
if(location.port!=='8765')el('jointLink').hidden=el('evaluationLink').hidden=el('feedbackLink').hidden=el('hierarchyLink').hidden=false;
const make = (tag, name, text) => {
  const item = document.createElement(tag);
  if (name) item.className = name;
  if (text != null) item.textContent = text;
  return item;
};
const arr = value => Array.isArray(value) ? value : [];
const dims = [['task','当前任务'],['stage','任务阶段'],['intent','用户意图'],['action','下一操作'],['next_task','下一任务']];
const verbs = { ...addedTasks,...addedIntents,...addedStages, tap:'点击',long_press:'长按',edit:'编辑',input:'输入',type:'输入',swipe:'滑动',scroll:'滚动',
  switch_app:'切换应用',back:'返回',copy:'复制',submit:'提交',new:'新建',resume:'恢复',continue:'继续' };
let dataset = 'usb';
let activeRequest;
let report, active = 0, mode = 'results', custom = null, pending = false;
const original = () => report.cases[active];
const current = () => custom || original();
const label = (value, fallback = '未判断') => {
  if (value == null || value === '') return fallback;
  if (Object.hasOwn(report.labels ?? {}, value)) return report.labels[value];
  return Object.hasOwn(verbs, value) ? verbs[value] : String(value);
};
const fmt = ms => !Number.isFinite(ms) ? '' : ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms';
const idx = n => String(n + 1).padStart(2, '0');
const valid = item => !item.error && !!item.output;

function renderReport() {
  const list = report.cases;
  el('model').textContent = report.model || '本地报告';
  const date = new Date(report.generated_at);
  const dateStr = report.generated_at && Number.isFinite(date.getTime()) ?
    '  ·  ' + date.toLocaleString('zh-CN', {hour12:false}) : '';
  const completed = list.filter(valid);
  el('reportInfo').textContent = (report.engine_version?'V'+report.engine_version+' · ':'') + '成功返回 ' + completed.length + ' / ' + list.length + dateStr;
  el('caseCount').textContent = list.length + ' 个案例';
  el('metrics').replaceChildren();
  const usb = dataset==='usb', live=dataset==='live', physical=usb||live;
  const main=physical?list.filter(c=>typeof c.scores.task==='boolean'):list;
  const actionRows = main.filter(c => c.gold?.action);
  const taskRows = main.filter(c => c.gold?.next_task_type);
  const metrics=physical?[dims[0],dims[2],['action','点击 Top 1'],['action_top3','点击 Top 3'],dims[4],
    usb?['all','全部点击 Top 1']:['on_time','按时命中']]:[...dims,['on_time','按时命中']];
  for (const [field, title] of metrics) {
    const key = field==='all'?'action':field;
    const eligible = field==='all'?list:key==='action'||key==='on_time'?actionRows:key==='next_task'?taskRows:main;
    const hits = eligible.filter(c => c.scores?.[key]).length;
    const block = make('div', 'metric');
    const line = make('div', 'value');
    line.append(make('b', '', eligible.length ? Math.round(hits * 100 / eligible.length) + '%' : '—'),
      make('small', '', hits + ' / ' + eligible.length));
    const meter = make('progress');
    meter.value = hits;
    meter.max = eligible.length || 1;
    meter.setAttribute('aria-label', title);
    block.append(make('span','',title), line, meter);
    if(usb)block.append(make('small','prior','上版 '+eligible.filter(c=>c.baseline[key]).length+' / '+eligible.length));
    el('metrics').append(block);
  }
  const secondary = el('secondary');
  secondary.replaceChildren();
  const fraction = (name, rows, key) => {
    if (rows.length && rows.some(row => typeof row.scores?.[key] === 'boolean')) {
      secondary.append(make('span','',name + '  ' + rows.filter(row => row.scores?.[key]).length + '/' + rows.length));
    }
  };
  if(usb)secondary.append(make('span','','前五项统计高德和哔哩哔哩，全部点击含时钟。下一任务只统计两次路线切换。'),
    make('span','','原窗口内首选命中 '+main.filter(c=>c.scores.action&&c.latency_ms<c.gold.observed_delay_ms).length+'/'+main.length));
  else if(live)secondary.append(make('span','','只统计通过页面核验的点击。#03 进入了视频页，未核实标题。'));
  else {
    fraction('操作 Top‑3',actionRows,'action_top3');
    fraction('操作空答正确',list.filter(c => !c.gold?.action),'action');
    fraction('下一任务空答正确',list.filter(c => !c.gold?.next_task_type),'next_task');
  }
  const times = completed.map(c => c.latency_ms).filter(Number.isFinite).sort((a,b) => a-b);
  if (times.length) {
    const time = p => fmt(p===0.5 && times.length%2===0 ? (times[times.length/2-1]+times[times.length/2])/2 : times[Math.ceil(times.length * p) - 1]);
    secondary.append(make('span','','响应 P50  ' + time(0.5) + '  /  P95  ' + time(0.95)));
  }
  el('caseList').replaceChildren();
  el('mobileList').replaceChildren();
  list.forEach((item, i) => {
    const checks = dims.map(([k]) => item.scores?.[k]).filter(v => typeof v === 'boolean');
    const count = checks.filter(Boolean).length;
    const info = !valid(item) ? '未返回' : item.audit?.verified===false?'部分核验':checks.length ? count + '/' + checks.length : '未计分';
    const style = !valid(item) ? 'fail' : count < checks.length || !checks.length ? 'warn' : '';
    const button = make('button', 'case');
    button.append(make('span','case-num',idx(i)), make('span','case-name',item.title),
      make('span','tag ' + style,info));
    button.onclick = () => select(i);
    el('caseList').append(button);
    const option = make('option','',idx(i) + '  ' + item.title + '  ·  ' + info);
    option.value = String(i);
    el('mobileList').append(option);
  });
}

function select(index) {
  if (pending || !report?.cases.length) return;
  active = (index + report.cases.length) % report.cases.length;
  custom = null;
  const buttons = [...el('caseList').children];
  buttons.forEach((button, i) => button.setAttribute('aria-current',String(i === active)));
  const node = buttons[active], container = el('caseList');
  const delta = node.getBoundingClientRect().top - container.getBoundingClientRect().top;
  if (delta < 0) container.scrollTop += delta - 5;
  else if (delta + node.offsetHeight > container.clientHeight) container.scrollTop += delta + node.offsetHeight - container.clientHeight + 5;
  el('mobileList').value = String(active);
  renderCase();
}

function actionName(action, targets) {
  if (!action) return '无明确操作';
  const target = targets?.[action.target_id];
  const name = action.label || target?.label;
  const verb = label(action.type, '操作');
  const detail = action.target_id ? ' · ' + action.target_id : '';
  return verb + (name ? '「' + name + '」' : '') + detail;
}

function trace(item, targets) {
  const events = el('events');
  events.replaceChildren();
  for (const frame of arr(item.frames)) {
    const li = make('li');
    const view = frame.current_view;
    const title = [view?.app || frame.context?.foreground_app_id, view?.page,
      frame.revision > 1 ? '修订 ' + frame.revision : ''].filter(Boolean).join(' · ');
    const details = make('div');
    const action = frame.action;
    details.append(make('strong', '', title || '当前页面未知'),
      make('div','event-info', action ?
        [actionName(action), action.region, action.value].filter(Boolean).join(' · ') : '系统状态变化'));
    const number = make('span','event-num',frame.seq ?? '–');
    if (frame.revision > 0) number.title = '观测修订 ' + frame.revision;
    li.append(number, details);
    events.append(li);
  }
  const controls = el('controls');
  controls.replaceChildren();
  const chosen = item.output?.next_actions?.[0]?.target_id;
  const nodes = Object.entries(targets || {});
  for (const [id, node] of nodes) {
    const repeated = nodes.some(([other, n]) => other !== id && n?.label === node?.label);
    const name = repeated && item.frames.at(-1)?.current_view?.entities?.[node?.entity_ref]?.name;
    const chip = make('span', 'chip' + (id === chosen ? ' picked' : ''), [node?.label || '未标注', name,id].filter(Boolean).join(' · '));
    chip.title = node?.operation || '';
    controls.append(chip);
  }
  if (!controls.childElementCount) controls.append(make('span','event-info','暂无可用控件'));
}

function predictions(item, targets) {
  const out = item.output, g = item.gold || {}, task = out?.current_task;
  const intent = out?.user_intents?.[0], action = out?.next_actions?.[0], next = out?.next_tasks?.[0];
  const taskName = (type, transition) => type ? [label(transition, ''),label(type)].filter(Boolean).join(' · ') : '无明确下一任务';
  const entries = [
    [label(task?.task_type), task?.goal, label(g.task_type)],
    [label(task?.stage??out?.semantic_state?.stage), out?.scene?.phase?.label, label(g.stage)],
    [label(intent?.intent_type), intent?.goal, label(g.intent)],
    [actionName(action, targets), action?.expected_result, actionName(g.action, targets)],
    [taskName(next?.task_type, next?.transition), next?.goal, taskName(g.next_task_type,g.transition)]
  ];
  el('rows').replaceChildren();
  el('goldHead').hidden = !!custom;
  entries.forEach(([pred,description,truth], i) => {
    const [key,heading] = dims[i];
    const score = !custom && valid(item) ? item.scores?.[key] : null;
    const row = make('tr', score === false ? 'mismatch' : '');
    const value = make('td','',valid(item) ? pred : '—');
    if (description && description !== pred) value.append(make('small','',description));
    row.append(make('td','',heading), value);
    if (!custom) {
      const gold = make('td');
      if (typeof score === 'boolean') {
        const icon = make('span',score ? 'pass' : 'miss',score ? '✓' : '✕');
        icon.title = score ? '符合预期' : '与预期不符';
        icon.setAttribute('aria-label',icon.title);
        gold.append(icon);
      }
      gold.append(document.createTextNode(score==null && ['usb','live'].includes(dataset)?
        (key==='stage'||key==='next_task'?'未标注':truth+'（未计分）'):truth));
      row.append(gold);
    }
    el('rows').append(row);
  });
  if(custom && item.ranking?.mode==='llm_final'){
    const {source,reason}=item.ranking;
    const first=out.foreground_forecast?.destinations?.[0]?.app_id;
    const reasons={timeout:'模型超时',unavailable:'模型不可用',malformed:'模型回复格式错误',
      abstained:'模型未给出排序',invalid_count:'候选数不符',duplicate:'候选重复',invalid_candidate:'候选越界'};
    const sources={model:'模型决定顺序',fallback:'沿用统计排序',single:'只有一个候选',none:'无可选应用'};
    const row=make('tr'), value=make('td','',first ? item.appProfiles?.[first]?.name || appName(item.frames,first) : '—');
    value.append(make('small','',[sources[source],reasons[reason]].filter(Boolean).join(' · ')));
    row.append(make('td','','下一应用'),value);
    el('rows').append(row);
  }
}

function appName(frames,id) {
  const known={home:'桌面','com.ohos.sceneboard':'桌面','com.huawei.hmos.clock':'时钟','com.huawei.hmos.calculator':'计算器'};
  return frames.findLast(f=>f.current_view?.app_id===id)?.current_view?.app ||
    (Object.hasOwn(known,id)?known[id]:id);
}

function transitionReason(f,frames,prior){
  const e=f?.transition_evidence;
  if(!e)return '';
  const kind=e.source==='request'?'请求':'控件';
  const app=appName(frames,prior?.[0]?.app_id ?? f.destinations[0].app_id);
  return '仅按应用路径首选'+appName(frames,e.prior_app_id)+'。同一'+kind+'下 '+e.support+'/'+e.matched+
    ' 次去往'+app+'，其他'+kind+'下为 '+e.comparison_support+'/'+e.comparison+' 次。';
}

function evidence(out) {
  const box = el('evidence');
  box.replaceChildren();
  function row(name, text) {
    if (!text) return;
    const li = make('li');
    li.append(make('span','',name),make('div','',text));
    box.append(li);
  }
  row('当前场景', out?.scene?.micro_scene);
  if(out?.semantic_state){
    const status={supported:'有直接证据',inferred:'根据线索推测',insufficient:'证据不足'};
    const {task,intent}=out.semantic_state;
    row('任务依据',status[task.status]);
    row('意图依据',status[intent.status]);
  }
  const states={same_reference:'回到同一对象，任务待确认',different_reference:'返回应用后对象已变',
    unconfirmed:'返回应用，缺少对象证据',closed:'已观察到完成或取消'};
  row('返回线索',states[out?.task_context?.return_state]);
  const forecast=out?.foreground_forecast;
  if(forecast?.destinations?.length){
    const name=id=>current().appProfiles?.[id]?.name||appName(current().frames,id);
    row('下一款应用',forecast.destinations.map(x=>name(x.app_id)).join(' · ')+
      (forecast.candidate_scope==='installed_apps'?'（设备目录）':
        forecast.candidate_scope==='prefix_only'?'（当前会话）':'（历史与当前会话）'));
    const ranking=current().ranking;
    if(ranking?.source==='model'&&ranking.prior?.length)row('统计首选',name(ranking.prior[0].app_id));
    if(forecast.weight_kind==='ordinal')row('名次权重',
      forecast.destinations.map(x=>x.rank_weight.toFixed(3)).join(' · ')+'（仅反映顺序）');
    const dep=current().dependency;
    if(dep){
      row('未完成步骤',dep.remaining);
      row('模型候选',dep.decision?.order.map(name).join(' · '));
      if(dep.decision?.route==='via_home')row('切换方式','经桌面打开目标应用');
      if(dep.prior?.length)row('统计首选',name(dep.prior[0].app_id));
      if(dep.mode==='shadow')row('实验首选',dep.destinations?.length?name(dep.destinations[0].app_id):'沿用先验');
      const desc={applied:'已计算联合排序',no_cue:'证据不足',prior_evidence:'保留已验证依据',
        unverified_route:'缺少前往该应用的依据',abstained:'模型未给出应用排序',timeout:'模型超时',no_alternative:'缺少可选去向'};
      row('任务推理',desc[dep.reason]||'保留原排序');
    }
    row('转移依据',transitionReason(forecast,current().frames,ranking?.prior));
    const fusion=current().fusion;
    if(fusion?.reason==='applied'){
      const first=list=>name(list[0].app_id)+' '+list[0].rank_weight.toFixed(3);
      row('首选与权重',first(fusion.prior)+' → '+first(forecast.destinations));
      const scope=fusion.stage_backoff?'任务和意图相同，页面及控件一致':'任务、阶段和意图一致';
      row('语义匹配','同路径下，'+scope+' '+fusion.matched+' 次，对照 '+fusion.comparison+' 次。');
    }
    if(forecast.outside)row('近期三款之外',name(forecast.outside.app_id));
    if(forecast.timing)row('预计距切换',fmt(forecast.timing.median_remaining_ms)+'（有后续切换时的中位数）');
  }
  const behavior=out?.next_behavior;
  if(behavior){
    row('下一行为',behavior.label+(behavior.specificity==='behavior_only'?'（仅类别）':''));
    if(behavior.evidence)row('行为历史','同类场景 '+behavior.evidence.total+' 次中有 '+behavior.evidence.support+' 次');
  }
  const method={model:'模型排序',avoid_reopen:'返回详情列表后，降低重复打开同一地点的优先级',
    sorted_position:'按刚才的排序优先考虑首张匹配卡片',verified_habit:'按已核验的历史偏好调整',
    recent_habit:'近期连续选择相同操作，已调整首选',query_preference:'刚提交的搜索词包含时间或热度线索',
    family_rank:'按行为类别和近期选择重排',post_filter:'刚执行相同排序，优先考虑结果卡片',
    linked_request:'原请求、检索对象和当前控件一致',
    trajectory_history:'相似轨迹中常用的入口',local_search:'本地识别搜索提交',abstained:'证据不足，未预测点击'};
  row('动作依据',method[out?.basis?.action]);
  if(out?.basis?.alternatives==='competing_habits')row('备选依据','两种近期偏好接近，保留模型首选并补充筛选项');
  if(out?.basis?.transition==='direct_entry')row('任务依据','由首选操作的唯一业务入口推断');
  for(const t of arr(out?.conditional_tasks)){
    const action=out.next_actions.find(a=>a.id===t.via_action_id);
    if(action)row('条件分支','如果点击“'+action.label+'”，可能'+t.goal+'（不计首选）');
  }
  if(!custom){
    row('真机核验',current().proof);
    if(current().original)row('上版首选',current().original.action || '未预测操作');
  }
  const refs = new Set([...arr(out?.current_task?.evidence), ...arr(out?.user_intents?.[0]?.evidence)]);
  for (const ev of arr(out?.observed?.events)) {
    if (refs.has(ev.seq)) row('事件 ' + ev.seq,ev.fact);
  }
  for (const m of arr(out?.memory_evidence)) {
    const rate = m.total?'（'+m.support+'/'+m.total+'）':Number.isFinite(m.matches) && m.opportunities ? '（' + m.matches + '/' + m.opportunities + '）' : '';
    const detail = [m.context || m.page, m.outcome || m.label || m.operation, m.foreground_app_id].filter(Boolean).join(' → ');
    if (detail) row(m.source==='personal_L3' && m.label ? '历史选择' : '记忆 ' + m.id, detail + rate);
  }
  row('待确认',out?.user_intents?.[0]?.unconfirmed || arr(out?.scene?.unresolved).join('、'));
  el('evidencePanel').hidden = !box.childElementCount;
}

function renderCase() {
  const item = current();
  el('title').textContent = original().title;
  el('position').textContent = idx(active);
  el('customBar').hidden = !custom;
  const delay = item.gold?.observed_delay_ms;
  const timing = [];
  if (Number.isFinite(item.latency_ms)) timing.push('推理 ' + fmt(item.latency_ms));
  if (!custom && Number.isFinite(delay)) timing.push((dataset==='usb'?'原等待窗口 ':dataset==='live'?'脚本等待 ':'操作间隔 ')+fmt(delay));
  if(!custom && dataset==='usb' && item.scores?.action && item.latency_ms>=delay)timing.push('超过原窗口 '+fmt(item.latency_ms-delay));
  if(!custom && item.audit?.tree_ms)timing.push('采集 '+fmt(item.audit.tree_ms));
  if (!custom && valid(item) && typeof item.scores?.on_time === 'boolean') {
    timing.push(item.scores.on_time ? '按时命中' : item.scores.action ? '迟到' : '操作未命中');
  }
  el('timing').textContent = timing.join(' · ');
  el('timing').classList.toggle('miss', !custom && (item.scores?.on_time === false ||
    (dataset==='usb' && item.scores?.action && item.latency_ms>=delay)));
  el('summary').textContent = item.fallback ? fallbackMessage(item.fallback)
    : item.error || item.output?.summary || (item.output ? '本轮没有可用摘要。' : '该场景没有模型结果。');
  el('summary').classList.toggle('error', !valid(item) || !!item.fallback);
  const last = arr(item.frames).at(-1);
  const view = last?.current_view;
  const targets = view?.app_id === last?.context?.foreground_app_id ? view?.targets : null;
  trace(item, targets);
  predictions(item, targets);
  evidence(item.output);
  setView(mode);
}

function setView(target) {
  mode = target;
  for (const button of document.querySelectorAll('.view')) {
    const chosen = button.dataset.target === target;
    button.classList.toggle('is-active', chosen);
    button.setAttribute('aria-pressed', String(chosen));
  }
  el('results').hidden = mode !== 'results';
  el('jsonPanel').hidden = mode === 'results';
  if (mode === 'results') return;
  const item = current();
  const input = mode === 'inputJson';
  el('jsonHint').textContent = input ? 'Runtime 轨迹与记忆' : 'Agent 1 语义快照';
  el('json').textContent = JSON.stringify(input ? editorInput(item) :
    item.output || {error:item.error || '无结果'}, null, 2);
  el('json').scrollTop = 0;
  el('copyLabel').textContent = '复制 JSON';
}

async function load() {
  el('refresh').disabled = true;
  for(const b of document.querySelectorAll('[data-set]')) b.disabled=true;
  try {
    let response = await fetch('/api/'+dataset, { cache:'no-store' });
    if(response.status===404 && dataset==='usb'){
      for(const b of document.querySelectorAll('[data-set="usb"],[data-set="live"]')) b.hidden=true;
      dataset='report';
      response=await fetch('/api/report',{cache:'no-store'});
    }
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.cases) || !data.cases.length) throw Error(data.error || '尚无本地测试结果。');
    report = data;
    el('dashboard').hidden = false;
    el('message').hidden = true;
    renderReport();
    select(Math.min(active, report.cases.length - 1));
  } catch (e) {
    el('message').hidden = false;
    el('message').classList.add('error');
    el('message').textContent = '无法读取报告。' + e.message + ' 请确认本地服务已启动并重新读取。';
  } finally {
    el('refresh').disabled = false;
    for(const b of document.querySelectorAll('[data-set]')){
      b.disabled=false;
      b.setAttribute('aria-pressed',String(b.dataset.set===dataset));
    }
  }
}

function clearPreview(){
  el('preview').hidden=true;
  el('editError').hidden=true;
}

// The JSON is the only source of truth. A pasted mode always wins.
function syncRankMode(){
  const ranking=el('rankMode'), recognition=el('semanticMode');
  try{
    const data=JSON.parse(el('raw').value);
    ranking.value=rankingMode(data);
    recognition.value=semanticMode(data);
    ranking.disabled=recognition.disabled=!data || typeof data!=='object';
  }catch{
    ranking.selectedIndex=recognition.selectedIndex=-1;
    ranking.disabled=recognition.disabled=true;
  }
}

function setInput(data){
  el('raw').value=JSON.stringify(data,null,2);
  syncRankMode();
  clearPreview();
}

function preview(packet,frames,profiles){
  const f=packet.foreground_forecast;
  const choices=f?.destinations.map(x=>profiles?.[x.app_id]?.name||appName(frames,x.app_id));
  const lead=choices?.length?'下一款不同应用（跳过桌面） · '+choices.join('、'):f?'尚无其他可选应用':'当前截点无应用预测';
  const box=el('preview');
  box.replaceChildren(make('strong','',lead));
  const why=transitionReason(f,frames);
  if(why)box.append(make('small','',why));
  if(packet.next_behavior)box.append(make('small','','下一行为 · '+packet.next_behavior.label));
  box.hidden=false;
}

async function predict(modeName) {
  if (pending) return;
  clearPreview();
  const local=modeName!=='full';
  const controls=['run','restore','raw','rankMode','semanticMode','example','fusion','dependency','quick'];
  try {
    pending=true;
    activeRequest=new AbortController();
    const {signal}=activeRequest;
    for(const id of controls)el(id).disabled=true;
    if(['example','fusion','dependency'].includes(modeName)){
      const sample=await fetch('/api/'+(modeName==='example'?'transition':modeName)+'-example',{signal});
      if(!sample.ok)throw Error('示例暂不可用');
      el('raw').value=JSON.stringify(await sample.json(),null,2);
    }
    const data = JSON.parse(el('raw').value);
    const frames = Array.isArray(data)?data:data?.frames;
    if (!Array.isArray(frames) || !frames.length || !frames.every(f => f && typeof f === 'object' && !Array.isArray(f))) {
      throw Error('请提供非空轨迹数组，或含 frames 的 JSON 对象。');
    }
    const input=editorInput(data);
    if(!local)el('runText').textContent = '正在推理…';
    const response = await fetch(local?'/api/forecast':'/api/predict?stream=1', {
      method:'POST', signal, headers:{'Content-Type':'application/json'},
      body:JSON.stringify(local ? {...input,memory:undefined} : input)
    });
    if (local) {
      const packet = await response.json();
      if (!response.ok) throw Error(packet.error);
      if (!signal.aborted) preview(packet,frames,input.appProfiles);
      return;
    }
    const result = await readPrediction(response, packet => {
      if (!signal.aborted) preview(packet,frames,input.appProfiles);
    });
    if (signal.aborted) return;
    custom = { ...input, output:result.output, fusion:result.fusion, dependency:result.dependency,
      ranking:result.ranking, latency_ms:result.latency_ms, fallback:result.error };
    mode = 'results';
    renderCase();
    el('editor').close();
  } catch (e) {
    if (activeRequest.signal.aborted) return;
    el('editError').textContent = e.message;
    el('editError').hidden = false;
  } finally {
    activeRequest = undefined;
    pending = false;
    for (const id of controls) el(id).disabled = false;
    syncRankMode();
    el('runText').textContent = '运行预测';
  }
}

for(const b of document.querySelectorAll('[data-set]')) b.onclick=()=>{
  if(pending)return;
  dataset=b.dataset.set;
  active=0;
  mode='results';
  load();
};
el('refresh').onclick = load;
el('prev').onclick = () => select(active - 1);
el('next').onclick = () => select(active + 1);
el('mobileList').onchange = e => select(Number(e.target.value));
document.addEventListener('keydown', e => {
  if (el('editor').open || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('select,textarea,input,pre')) return;
  if (e.key === 'ArrowLeft') select(active - 1);
  if (e.key === 'ArrowRight') select(active + 1);
});
for (const button of document.querySelectorAll('.view')) button.onclick = () => setView(button.dataset.target);
el('edit').onclick = () => {
  setInput(editorInput(current()));
  el('editor').showModal();
};
el('close').onclick = () => { activeRequest?.abort(); el('editor').close(); };
el('editor').oncancel = () => activeRequest?.abort();
el('raw').oninput=()=>{syncRankMode();clearPreview();};
el('rankMode').onchange = el('semanticMode').onchange = () => {
  setInput(selectModes(JSON.parse(el('raw').value), el('rankMode').value, el('semanticMode').value));
};
el('restore').onclick = () => setInput(editorInput(original()));
el('example').onclick = () => predict('example');
el('fusion').onclick = () => predict('fusion');
el('dependency').onclick = () => predict('dependency');
el('quick').onclick = () => predict('local');
el('run').onclick = () => predict('full');
el('reset').onclick = () => { custom = null; renderCase(); };
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(el('json').textContent);
    el('copyLabel').textContent = '已复制';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(el('json'));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    el('copyLabel').textContent = '请手动复制';
  }
};
load();
