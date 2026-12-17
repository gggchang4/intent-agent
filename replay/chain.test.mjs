import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateActions } from './evaluate.mjs';
import { readFileSync } from 'node:fs';
import { canUseBehavior, canUsePrediction, candidates, countOutcomes, isCurrent, isNewer, lookupPlaceMemory, placeEvent, shareProgress, snapshot } from './chain.mjs';

const read = name => JSON.parse(readFileSync(new URL('../doc/agent1-' + name + '.example.json', import.meta.url)));
const input = read('input');
const expected = read('output');
const v = input.current_view;
const store = { id: 'place_1', ...v.entities.e1 };
const group = { id: 't1', task_type: 'group_chat', app_id: 'app_chat', app: '微信',
  goal: '在原群聊中沟通地点', stage: '已复制店名并切出', evidence: [40], conversation_ref: 'c7' };
const objects = { e1: store.id };
const state = {
  session: 's7', seq: 42, revision: 1, objects, suspended: [group],
  current: { id: 't2', task_type: 'place_lookup', app_id: v.app_id, app: v.app,
    goal: '在搜索结果中定位群聊提到的餐厅', object: store, stage: '查看' + v.page,
    status: 'active', source_task_id: 't1', evidence: [41, 42] },
  events: [
    { seq: 40, app_id: 'app_chat', kind: 'place_name_copied', fact: '在微信群聊中复制 A 餐厅的店名', conversation_ref: 'c7', name_ref: 'name_1' },
    { seq: 41, app_id: 'app_map', kind: 'place_searched', fact: '在高德地图搜索同一店名', name_ref: 'name_1' },
    placeEvent(input, objects)
  ]
};
// 模拟端侧检索返回和一次模型排序，不从预期快照反推结果。
const prefix = {
  session: 's7', copied: state.events[0], searched: state.events[1], entity_ref: 'e1'
};
const index = { version: 'mem_7', records: [
  { id: 'm1', scope: 'group_place_details', source: 'personal_L2', context: '从微信群复制店名后在地图查看门店',
    outcome: '下一项任务是恢复原群聊', matches: 12, opportunities: 18 },
  { id: 'm2', scope: 'group_place_details', source: 'personal_L3', context: '从微信群复制店名，在地图打开门店详情，页面有分享入口',
    outcome: '下一次操作直接点击分享', matches: 9, opportunities: 18 },
  { id: 'm3', source: 'ui_transition', app_id: 'app_map', app_build: 'demo-1', page: '门店详情',
    operation: 'open_share_panel', foreground_app_id: 'app_map' }
] };
const memory = lookupPlaceMemory(input, prefix, index);
const draft = {
  session: 's7', seq: 42, revision: 1,
  summary: '用户从微信群复制店名，在高德地图打开 A 餐厅东门店详情。最可能先在地图内打开分享面板，之后可能回到原群聊。另一种可能是直接在地图查看路线。',
  scene: { macro_scene: null, micro_scene: '从群聊进入地图查找具体门店', interaction: '前台主动查询',
    unresolved: ['是否计划到店', '是否要把位置发回原群'] },
  intents: [
    { id: 'i1', goal: '把东门店的准确位置分享给他人', object_id: 'place_1', evidence: [40, 41, 42],
      memory_refs: ['m2'], unconfirmed: '是否会选择原群聊作为接收方', success_event: 'location_sent' },
    { id: 'i2', goal: '了解前往东门店的路线和预计耗时', object_id: 'place_1', evidence: [41, 42],
      memory_refs: [], unconfirmed: '是否实际出发、采用何种交通方式', success_event: 'route_options_shown' }
  ],
  actions: [
    { id: 'a1', type: 'tap', target_id: 's1', operation: 'open_share_panel', object_id: 'place_1',
      intent_ids: ['i1'], memory_refs: ['m2'], expected_result: '在地图内打开分享面板，等待选择渠道' },
    { id: 'a2', type: 'tap', target_id: 'r1', operation: 'view_routes', object_id: 'place_1',
      intent_ids: ['i2'], memory_refs: [], expected_result: '打开以东门店为终点的路线页' }
  ],
  tasks: [
    { id: 'b1', state: 'candidate', intent_id: 'i1', via_action_id: 'a1', transition: 'resume',
      resume_task_id: 't1', goal: '回到原群聊，继续讨论东门店的位置', object_id: 'place_1',
      evidence: [40, 41, 42], memory_refs: ['m1'] },
    { id: 'b2', state: 'candidate', intent_id: 'i2', via_action_id: 'a2', transition: 'new',
      resume_task_id: null, task_type: 'route_planning', goal: '比较前往东门店的出行方案', object_id: 'place_1',
      app_id: 'app_map', app: '高德地图', evidence: [41, 42], memory_refs: [] }
  ]
};

test('架构方案内嵌的输入、分支与独立 JSON 一致', () => {
  const doc = readFileSync(new URL('../doc/Agent 1 架构方案.md', import.meta.url), 'utf8');
  const samples = [...doc.matchAll(/\x60{3}json\s*([\s\S]*?)\x60{3}/g)].map(m => JSON.parse(m[1]));
  assert.deepEqual(samples.find(x => x.kind === 'user_action' && x.seq === input.seq), input);
  assert.deepEqual(samples.find(x => x.id === expected.next_tasks[0].id), expected.next_tasks[0]);
});

test('旧树 d2 与新树 s1 分开绑定，组装结果逐字段等于文档快照', () => {
  assert.notEqual(input.action.view, v.id);
  assert.equal(input.action.region, store.name + '·' + store.branch);
  assert.ok(!candidates(input, state.objects).some(c => c.target_id === input.action.target_id));
  assert.deepEqual(snapshot(input, state, memory, draft), expected);
});

test('视图未到时仍可预测系统操作，不能凭空补出分享控件', () => {
  const pending = { ...input, revision: 0, current_view: null };
  assert.deepEqual(candidates(pending, {}).map(c => c.type), ['back', 'switch_app']);
  assert.ok(isNewer(input, pending) && !isNewer(pending, input) && !isNewer(input, input));
});

test('新页面只改变观测版本，旧候选不能沿用', () => {
  const refresh = { ...input, revision: 2, current_view: { ...v, id: 'v9' } };
  assert.ok(isNewer(refresh, input) && !isCurrent(expected, refresh));
  assert.throws(() => snapshot(refresh, state, memory, draft), /检索结果已过期/);
});

test('动作 43 上行途中，云端看似有效的 42 已被端侧拒绝', () => {
  const device = { ...input, seq: 43, revision: 0 };
  assert.ok(isCurrent(expected, input) && !isCurrent(expected, device));
  assert.ok(!isNewer({ ...input, revision: 9 }, device));
  assert.ok(!isCurrent(expected, { ...input, session: 's8' }));
});

test('能力、对象、历史引用和任务恢复必须有据可查', () => {
  for (const change of [
    d => { d.actions[0].type = 'long_press'; },
    d => { d.actions[0].object_id = 'another_place'; },
    d => { d.intents[0].memory_refs = ['missing']; },
    d => { d.tasks[0].resume_task_id = 't9'; },
    d => { d.tasks[0].via_action_id = 'old'; },
    d => { d.tasks[0].evidence.push(43); }
  ]) {
    const invalid = structuredClone(draft);
    change(invalid);
    assert.throws(() => snapshot(input, state, memory, invalid));
  }
});

test('冷启动可以只预测操作，应用升级后旧页面跳转记录不再适用', () => {
  const partial = { ...draft, summary: '用户正在查看东门店详情，下一步可能打开分享面板。',
    intents: [], tasks: [], actions: [{ ...draft.actions[0], expected_result: '打开分享面板', intent_ids: [], memory_refs: [] }] };
  const cold = snapshot(input, state, null, partial);
  assert.deepEqual(cold.memory_evidence, []);
  assert.equal(cold.next_actions[0].expected_foreground_app_id, null);
  const updated = { ...input, current_view: { ...v, app_build: 'demo-2' } };
  const next = lookupPlaceMemory(updated, prefix, index);
  assert.ok(!next.records.some(m => m.id === 'm3'));
  assert.equal(snapshot(updated, state, next, partial).next_actions[0].expected_foreground_app_id, null);
});

test('回到微信、恢复原群与发送成功可分别验证', () => {
  const check = (view, events = []) => shareProgress(group, draft.intents[0],
    { foregroundApp: view?.app_id, view, attempt: 'share_1', events });
  const confirm = { app_id: 'app_chat', page: '发送确认页', conversation_ref: 'c7' };
  const chat = { ...confirm, page: '聊天页', continued: true };
  const sent = { attempt: 'share_1', kind: 'location_sent', object_id: 'place_1' };
  assert.deepEqual(check(confirm), { foreground: true, resumed: null, sent: null });
  assert.deepEqual(check(chat), { foreground: true, resumed: true, sent: null });
  assert.deepEqual(check({ ...chat, conversation_ref: 'c9' }, [sent]), { foreground: true, resumed: false, sent: true });
  assert.equal(check(chat, [{ ...sent, object_id: 'place_2' }]).sent, null);
  assert.equal(check({ ...chat, conversation_ref: null }).resumed, null);
  assert.equal(check(chat, [{ ...sent, attempt: 'prior' }]).sent, null);
  assert.deepEqual(check(null), { foreground: null, resumed: null, sent: null });
});

test('按实际机会去重，独立计算 L2 和 L3 的命中与分母', () => {
  const rows = [
    { session: 's7', opportunity: 42, shareFirst: false, resumedGroup: true },
    { session: 's7', opportunity: 42, shareFirst: false, resumedGroup: true },
    { session: 's8', opportunity: 42, shareFirst: true, resumedGroup: null },
    { session: 's9', opportunity: 42, shareFirst: true, resumedGroup: false }
  ];
  assert.deepEqual(countOutcomes(rows, 'shareFirst'), { matches: 2, opportunities: 3 });
  assert.deepEqual(countOutcomes(rows, 'resumedGroup'), { matches: 1, opportunities: 2 });
});

test('缺失复制证据、跨店搜索或历史中的未来事件不能触发同名复制规律', () => {
  for (const p of [
    { ...prefix, copied: null },
    { ...prefix, copied: { ...prefix.copied, kind: 'text_selected' } },
    { ...prefix, searched: { ...prefix.searched, name_ref: 'name_2' } },
    { ...prefix, searched: { ...prefix.searched, seq: 43 } }
  ]) {
    const result = lookupPlaceMemory(input, p, index);
    assert.ok(!result.records.some(r => r.source.startsWith('personal_')));
  }
  const withoutShare = { ...input, current_view: { ...v, targets: { r1: v.targets.r1 } } };
  assert.deepEqual(lookupPlaceMemory(withoutShare, prefix, index).records.map(r => r.id), ['m1']);
});

test('新树未就绪时保留系统前台，下一操作可只给类别', () => {
  const pending = { ...input, revision: 0, current_view: null };
  const unknown = { ...state, revision: 0, current: null, objects: {}, events: state.events.slice(0, 2) };
  const partial = { session: 's7', seq: 42, revision: 0, summary: '等待新页面', scene: null, intents: [], tasks: [],
    actions: [{ id: 'a3', type: 'tap', target_id: null, object_id: null, intent_ids: [], memory_refs: [] }] };
  const snap = snapshot(pending, unknown, null, partial);
  assert.equal(snap.observed.foreground_app_id, 'app_map');
  assert.equal(snap.next_actions[0].target_id, null);
  assert.equal(snap.next_actions[0].expected_foreground_app_id, null);
  assert.throws(() => snapshot(input, state, null, partial), /推理结果已过期/);
});

test('实际后续更新记忆，新版只供下一次查询，已发布快照保持不变', () => {
  const before = snapshot(input, state, memory, draft);
  const observedAction = { type: 'tap', target_id: 's1', window: 'w2', view: 'v8' };
  const original = { app_id: 'app_chat', page: '聊天页', conversation_ref: 'c7', continued: true };
  const outcome = shareProgress(group, before.user_intents[0], { foregroundApp: 'app_chat', view: original });
  const row = { session: input.session, opportunity: input.seq,
    shareFirst: observedAction.type === 'tap' && v.targets[observedAction.target_id].label === '分享' &&
      observedAction.window === v.window && observedAction.view === v.id,
    resumedGroup: outcome.resumed };
  const nextIndex = structuredClone(index);
  nextIndex.version = 'mem_8';
  for (const [id, field] of [['m1', 'resumedGroup'], ['m2', 'shareFirst']]) {
    const delta = countOutcomes([row, row], field);
    const m = nextIndex.records.find(r => r.id === id);
    m.matches += delta.matches;
    m.opportunities += delta.opportunities;
  }
  const nextInput = structuredClone(input);
  nextInput.session = 's8';
  nextInput.current_view.entities.e1.name_ref = 'new_name';
  const nextPrefix = { session: 's8', entity_ref: 'e1',
    copied: { seq: 36, app_id: 'app_chat', kind: 'place_name_copied', name_ref: 'new_name' },
    searched: { seq: 39, app_id: 'app_map', kind: 'place_searched', name_ref: 'new_name' } };
  const next = lookupPlaceMemory(nextInput, nextPrefix, nextIndex);
  assert.deepEqual(next.records.slice(0, 2).map(r => [r.matches, r.opportunities]), [[13, 19], [10, 19]]);
  assert.equal(next.version, 'mem_8');
  assert.deepEqual(before, expected);
});

test('跨应用后操作仍属于旧窗口，新前台由系统信号独立确认', () => {
  const jump = { ...input, seq: 44, revision: 0,
    action: { ...input.action, view: 'v9', target_id: 'channel', label: '微信', region: '分享面板' },
    current_view: null, context: { ...input.context, foreground_app_id: 'app_chat' } };
  const s = { ...state, seq: 44, revision: 0, objects: {},
    events: [...state.events, { seq: 44, app_id: jump.action.app_id, kind: 'share_channel_selected' }] };
  const next = snapshot(jump, s, null, { session: 's7', seq: 44, revision: 0,
    summary: '已选微信，正在等待会话页面', scene: null, intents: [], actions: [], tasks: [] });
  assert.equal(next.observed.events.at(-1).app_id, 'app_map');
  assert.equal(next.observed.foreground_app_id, 'app_chat');
  assert.equal(next.observed.view, null);
  assert.equal(next.suspended_tasks[0].id, 't1');
});

test('旧卡片与新分店不一致、页面未到或应用未适配时只确认点击', () => {
  for (const inputVariant of [
    { ...input, action: { ...input.action, region: 'A 餐厅·西门店' } },
    { ...input, current_view: null },
    { ...input, current_view: { ...v, app_build: 'unknown' } },
    { ...input, current_view: { ...v, targets: { s1: v.targets.s1 } } }
  ]) {
    const e = placeEvent(inputVariant, objects);
    assert.equal(e.kind, 'tap');
    assert.equal(e.object_id, undefined);
  }
  assert.equal(placeEvent({ ...input, kind: 'state_change', action: null }, objects), null);
});

test('控件语义由端侧绑定，任务和分支不得伪造状态或引入额外指令', () => {
  for (const change of [
    d => { d.actions[0].target_id = 'p1'; },
    d => { d.tasks[0].object_id = 'missing'; },
    d => { d.tasks[0].state = 'confirmed'; },
    d => { d.tasks[0].state = 'supported'; },
    d => { d.tasks[1].app_id = 'invented'; },
    d => { d.intents[0].id = d.intents[1].id; },
    d => { d.actions[1] = { ...d.actions[0], id: 'a2' }; }
  ]) {
    const invalid = structuredClone(draft);
    change(invalid);
    assert.throws(() => snapshot(input, state, memory, invalid));
  }
  const untrusted = structuredClone(draft);
  for (const row of [untrusted.scene, ...untrusted.actions, ...untrusted.intents, ...untrusted.tasks]) {
    row.execute = 'unexpected';
  }
  assert.deepEqual(snapshot(input, state, memory, untrusted), expected);
});

test('微信已回前台但仍收到旧地图树，跳过旧控件及页面规律', () => {
  const stale = { ...input, context: { ...input.context, foreground_app_id: 'app_chat' } };
  assert.deepEqual(candidates(stale, objects).map(x => x.type), stale.system_actions);
  assert.deepEqual(lookupPlaceMemory(stale, prefix, index).records, []);
  assert.equal(placeEvent(stale, objects).kind, 'tap');
  assert.ok(!isCurrent(expected, stale));
  assert.throws(() => snapshot(stale, state, memory, draft), /不匹配/);
});

test('同层不同场景与跨会话线索不能误命中个人记忆', () => {
  const other = { ...index.records[0], id: 'm4', scope: 'shopping_checkout' };
  const mixed = { ...index, records: [...index.records, other] };
  assert.deepEqual(lookupPlaceMemory(input, prefix, mixed).records, memory.records);
  const returned = lookupPlaceMemory({ ...input, session: 's8' }, prefix, mixed);
  assert.deepEqual(returned.records.map(m => m.id), ['m3']);
});

test('修改事件、记忆和草稿不会改变已发布的历史快照', () => {
  const [s, m, d] = structuredClone([state, memory, draft]);
  const result = snapshot(input, s, m, d);
  s.events.push({ seq: 43, kind: 'tap' });
  s.current.object.name = '另一家店';
  m.records[0].matches = 13;
  d.intents[0].memory_refs.push('m1');
  assert.deepEqual(result, expected);
});

test('会话版本不变时也要拒绝超时、暂停和空答的预测', () => {
  const opts = { enabled: true, nowMs: 550, deadlineMs: 600 };
  assert.ok(canUsePrediction(expected, input, opts));
  assert.ok(!canUsePrediction(expected, input, { ...opts, nowMs: 600 }));
  assert.ok(!canUsePrediction(expected, input, { ...opts, enabled: false }));
  assert.ok(!canUsePrediction(expected, { ...input, schema_version: 2 }, opts));
  const empty = snapshot(input, state, null, { ...draft, summary: '查看门店', intents: [], actions: [], tasks: [] });
  assert.equal(empty.prediction_status, 'abstained');
  assert.ok(!canUsePrediction(empty, input, opts));
  assert.equal(canUsePrediction({ ...empty, prediction_status: 'ranked' }, input, opts), false);
  const taskOnly = snapshot(input, state, null, { ...draft, intents: [], actions: [],
    tasks: [{ ...draft.tasks[1], intent_id: null, via_action_id: null }] });
  assert.equal(canUsePrediction(taskOnly, input, opts), true);
});

test('观测不完整时动作和行为都不可用，只有行为的空答仍可单独评估', () => {
  const opts = { enabled: true, nowMs: 1, deadlineMs: 2 };
  const packet = { ...expected, prediction_status: 'abstained', next_actions: [], next_tasks: [],
    next_behavior: { type: 'input', specificity: 'behavior_only', action_ids: [] } };
  assert.equal(canUsePrediction(packet, input, opts), false);
  assert.equal(canUseBehavior(packet, input, opts), true);
  for (const [result, frame] of [[null, input], [{ ...packet, observed: null }, input],
    [packet, null], [packet, { ...input, context: null }]]) {
    assert.equal(isCurrent(result, frame), false);
    assert.equal(canUseBehavior(result, frame, opts), false);
    assert.equal(canUsePrediction({ ...result, prediction_status: 'ranked' }, frame, opts), false);
  }
  for (const gate of [undefined, null, {}, { ...opts, nowMs: NaN }]) {
    assert.equal(canUsePrediction(expected, input, gate), false);
    assert.equal(canUseBehavior(packet, input, gate), false);
  }
});

const opportunity = { input, packet: expected, opportunity: 'detail-1', arrivalMs: 400,
  deadlineMs: 900, targetMs: 1000, readyMs: 700,
  actual: { type: 'tap', app_id: 'app_map', window: 'w2', view: 'v8', target_id: 's1', object_id: 'place_1' } };

test('同一家店的路线和分享是不同操作，选错按钮不能算精确命中', () => {
  const route = { ...opportunity, actual: { ...opportunity.actual, target_id: 'r1' } };
  assert.equal(evaluateActions([route], 1).exact, 0);
  assert.equal(evaluateActions([route], 3).exact, 1);
  const otherView = { ...opportunity, actual: { ...opportunity.actual, view: 'v9' } };
  assert.equal(evaluateActions([otherView]).exact, 0);
});

test('晚到、未返回和空答都保留在分母，命中与实际准备完成分别计数', () => {
  const rows = [{}, { readyMs: 1005 }, { arrivalMs: 1020 }, { packet: null },
    { packet: { ...expected, prediction_status: 'abstained', next_actions: [] } },
    { arrivalMs: 915 }, { actual: null }].map((r, i) => ({ ...opportunity, opportunity: i, ...r }));
  assert.deepEqual(evaluateActions(rows), { opportunities: 6, unlabelled: 1,
    exact: 4, onTime: 2, ready: 1, onTimeRate: 2 / 6 });
  assert.equal(evaluateActions([{ ...opportunity, actual: null }]).onTimeRate, null);
  assert.throws(() => evaluateActions([opportunity, opportunity]), /重复/);
});
