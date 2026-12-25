import { wording } from './display-text.mjs';
import { isApp } from './app-visits.mjs';
import { displayName as name } from './model-input.mjs';
import { components, primaryIntent } from './intents.mjs';
import { packetScope } from './identity.mjs';
import { expanded, intentVerb, intentObject, projectIntent } from './vocabulary.mjs';
import { hasForeground, outputVersion } from './snapshot.mjs';

export const engineVersion = 11;

// Keep only the evidence needed to render the result. Do not hold on to a
// prediction session or a provider response. Never use prose to rank a candidate.
export function captureEvidence(ctx, packet, { error, issues = [], proposal } = {}) {
  if (ctx.structured) packet.observation_id = ctx.version.id;
  if (error === 'stale') {
    packet.superseded = true;
    packet.foreground_forecast = null;
  }
  if (issues.length) packet.invalid_fields = issues;
  if (!packet.current_task && packet.semantic_state?.stage && proposal?.task_support !== 'insufficient' &&
      Array.isArray(proposal?.evidence) &&
      proposal.evidence.length && proposal.evidence.every(n => ctx.liveEvents.has(n)) &&
      proposal.evidence.includes(ctx.last.seq)) {
    packet.stageEvidence = { stage: packet.semantic_state.stage, evidence: [...new Set(proposal.evidence)],
      description: proposal.scene_description ?? null };
  }
  const scene = packet.current_task ?? packet.stageEvidence;
  if (proposal?.scene_detail && scene?.description === proposal.scene_description)
    scene.detail = proposal.scene_detail;
  // A grounded request may refer to a visible object without a classified task.
  // Copy only the checked names needed by fallbacks, never the full view.
  for (const row of packet.user_intents ?? []) {
    if (!row.object_id || row.description) continue;
    const key = Object.keys(ctx.objects).find(k => ctx.objects[k] === row.object_id);
    if (key) row.objectName = objectName(ctx.v?.entities[key]);
  }
  const f = packet.foreground_forecast;
  if (f?.destinations.length) {
    const names = [];
    for (const { app_id: id } of f.destinations) {
      const profile = ctx.appProfiles && Object.hasOwn(ctx.appProfiles, id) && ctx.appProfiles[id];
      const prior = ctx.prefix.findLast(r => r.current_view?.app_id === id)?.current_view;
      const apps = ctx.last.context.apps;
      const title = name(profile?.name) || name(apps && Object.hasOwn(apps, id) && apps[id]) || name(prior?.app);
      if (title && title !== id) names.push([id, title]);
    }
    if (names.length) packet.appNames = Object.fromEntries(names);
  }
  return packet;
}

const end = text => /[。！？.!?]$/u.test(text) ? text : text + '。';
const label = code => code && code !== 'other' && Object.hasOwn(expanded.labels, code) ? expanded.labels[code] : null;
function objectName(entity) {
  const { name: title, branch } = entity ?? {};
  return name(title) && [name(title), name(branch)].filter(Boolean).join(' · ');
}

function sceneOf(packet, status, retained) {
  const task = packet.current_task && packet.semantic_state?.task?.status !== 'insufficient'
    ? packet.current_task : null;
  const row = task ?? packet.stageEvidence;
  const evidence = row?.evidence ?? [];
  const text = wording(row);
  const supported = code => evidence.length && (code !== 'other' || !!text);
  const type = supported(task?.task_type) && expanded.tasks.has(task?.task_type) ? task.task_type : null;
  const stage = supported(row?.stage) && expanded.stages.has(row?.stage) ? row.stage : null;
  const available = type || stage;
  let description;
  if (available && text) description = text;
  else if (available) {
    const object = objectName(task?.object);
    const at = name(task?.app) && task.app !== task.app_id ? '在「' + task.app + '」中' : '';
    const activity = label(type), step = label(stage);
    const subject = object ? '「' + object + '」' : '';
    const detail = step === '查看详情' && subject ? '查看' + subject + '的详情'
      : (step || activity || '查看当前页面') + (subject ? '，涉及' + subject : '');
    description = end('用户' + at + '正在' +
      (activity && step && !subject ? activity + '，当前步骤为' + step : detail));
  } else description = status === 'pending' ? '正在判断用户当前的任务和进度。'
    : status === 'failed' ? '本次未能获得有效的场景判断。' : '当前证据不足，无法确定正在进行的任务和阶段。';
  return { status: type && stage ? 'available' : available ? 'partial' : status,
    description, task_type: type, stage, evidence: available ? [...evidence] : [], ...(available && retained && { origin: 'retained' }) };
}

function purpose(packet, row, parts, support) {
  if (row.description) return wording(row);
  const task = packet.current_task;
  const target = row.objectName || (row.object_id && row.object_id === task?.object?.id && objectName(task.object));
  const goal = label(projectIntent(parts.action, parts.object_type, expanded));
  const who = { group: '群聊', contact: '联系人', source: '原会话' }[parts.target];
  const prefix = support === 'supported' ? '用户希望' : '用户可能想';
  const subject = target ? '「' + target + '」' : '';
  if (parts.action === 'share') {
    const item = parts.object_type === 'location' ? (subject ? subject + '的位置' : '位置')
      : subject || (parts.object_type === 'file' ? '文件' : '当前内容');
    return end(prefix + (who ? '把' + item + '发给' + who : '分享' + item));
  }
  if (subject && parts.action === 'navigate') return end(prefix + '查找到' + subject + '的路线');
  if (subject && parts.action === 'call') return end(prefix + '打电话联系' + subject);
  if (!goal) return subject ? '用户可能想进一步处理' + subject + '，具体目的尚不明确。'
    : '可以初步判断操作方向，具体目的仍不清楚。';
  return end(prefix + goal + (subject ? '，涉及' + subject : ''));
}

function intentOf(packet, status) {
  const candidates = [];
  for (const row of packet.user_intents ?? []) {
    const actual = components(row);
    const grade = actual ? row.support : packet.semantic_state?.intent?.status;
    if (!row.evidence?.length || grade === 'insufficient') continue;
    const parts = actual ?? (row.intent_type && intentVerb(row.intent_type) ?
      { action: intentVerb(row.intent_type), object_type: intentObject(row.intent_type), target: null } : null);
    if (!parts) continue;
    const support = grade === 'supported' ? 'supported' : 'inferred';
    const { action, object_type, target } = parts;
    candidates.push({ action, object_type, ...(target && { target }), support, evidence: [...row.evidence],
      ...(row.origin === 'retained' && { origin: row.origin }), description: purpose(packet, row, parts, support) });
  }
  const primary = primaryIntent({ user_intents: candidates });
  let description;
  if (primary) {
    // Only the head carries the primary text. Other goals need their own
    // words, including ties with the same action and object category.
    description = primary.description;
    delete primary.description;
  } else if (candidates.length) {
    const level = candidates.some(c => c.support === 'supported') ? 'supported' : 'inferred';
    const options = candidates.filter(c => c.support === level).map(c => c.description);
    description = '目前还不能确定唯一目的。' + [...new Set(options)].join('');
  } else description = status === 'pending' ? '正在分析用户希望达成的目的。'
    : status === 'failed' ? '本次未能获得有效的意图判断。' : '当前证据不足，无法确定用户的最终目的。';
  return { status: primary ? 'available' : candidates.length ? 'candidates' : status,
    description, primary_rank: primary ? candidates.indexOf(primary) + 1 : null, candidates };
}

function nextAppOf(packet) {
  const f = packet.foreground_forecast;
  const current = packet.observed.foreground_app_id;
  const app_ids = hasForeground(packet) ? f.destinations.map(r => r.app_id) : [];
  const status = packet.superseded ? 'failed' : app_ids.length ? 'available'
    : isApp(current) ? 'no_candidates' : 'unknown_foreground';
  const names = app_ids.map(id => {
    const title = packet.appNames && Object.hasOwn(packet.appNames, id) && packet.appNames[id];
    return '「' + (title || name(id) || '未命名应用') + '」';
  });
  const description = app_ids.length ? '如果本次会话继续切换应用，最可能打开' + names[0] +
    (names.length > 1 ? '，其次是' + names.slice(1).join('、') : '') + '。'
    : status === 'failed' ? '观测已过期，请以最新结果为准。'
    : status === 'unknown_foreground' ? '尚未确认当前前台应用，暂时无法预测下一应用。'
    : '当前没有其他可用的候选应用，暂时无法预测下一应用。';
  return { status, description, app_ids, candidate_count: f?.candidate_count ?? 0 };
}

// The one public contract for prepared, streaming, offline and final results.
export function present(packet, { pending = false, error } = {}) {
  const { session, through_seq: seq, revision, as_of, observed, observation_id, invalid_fields } = packet;
  const scope = packetScope(packet);
  const status = key => packet.superseded || error || invalid_fields?.includes(key) ||
    invalid_fields?.includes(key + '.description') ? 'failed'
    : pending ? 'pending' : 'insufficient';
  return {
    schema_version: outputVersion, engine_version: engineVersion, session, through_seq: seq, revision, as_of,
    observed: { view: observed.view, foreground_app_id: observed.foreground_app_id,
      ...(scope && { account_scope: scope }) },
    ...(observation_id && { observation_id }), ...(packet.superseded && { superseded: true }),
    ...(invalid_fields && { invalid_fields: [...invalid_fields] }),
    scene: sceneOf(packet, status('scene'), !!error),
    intent: intentOf(packet, status('intent')),
    next_app: nextAppOf(packet)
  };
}
