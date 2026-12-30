import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../demo/runtime/finalize.mjs';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { learnVerifiedMemory } from '../demo/forecast/learning.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { localProposal } from '../demo/observation/requests.mjs';
import { recentChoices } from '../demo/forecast/habits.mjs';
import { category } from '../demo/shared/capabilities.mjs';
import { at, observation } from './fixtures/observation.mjs';

const tap = (label, operation, entity_ref) => ({ label, operation, entity_ref, actions: ['tap'] });
const video = actions => ({ task: 'video_watch', intent: 'watch_video', actions });

test('搜索只在查询与唯一入口一致时走本地路径', async t => {
  const { frame, v } = observation(1);
  frame.action.type = 'edit';
  v.entities.item.type = '视频关键词';
  v.targets = { go: tap('搜索', 'search', 'item') };
  t.mock.method(globalThis, 'fetch', () => assert.fail('不应请求模型'));
  const { model, output } = await predict([frame]);
  assert.equal(model, 'local');
  assert.equal(output.next_actions[0].target_id, 'go');
  const prior = structuredClone(frame);
  prior.seq = 0;
  prior.action = { ...prior.action, type: 'instruction', region: 'An independent instruction.' };
  const unresolved = prepare([prior, frame]);
  assert.ok(unresolved.requestInput);
  assert.equal(localProposal(unresolved), null);
  v.targets.duplicate = structuredClone(v.targets.go);
  assert.equal(localProposal(prepare([frame])), null);
  delete v.targets.duplicate;
  frame.action.region = '不同的查询';
  assert.equal(localProposal(prepare([frame])), null);
});

function results(day) {
  const sample = observation(day);
  const { v } = sample;
  v.visible_order = ['a', 'b', 'c'];
  for (const id of v.visible_order) {
    v.entities[id] = { type: '视频', name: '视频' + id };
    v.targets[id] = tap('视频' + id, 'open_video', id);
  }
  return sample;
}

test('排序只提升同页已召回、能识别的首张视频卡片', () => {
  const { frame, v, actual } = results(5);
  const current = structuredClone(frame);
  current.seq++;
  current.available_at = current.event_at = at(5, 1);
  current.action = actual;
  current.current_view.id = 'sorted';
  v.visible_order = ['c', 'b', 'a'];
  const first = (other = 'a') => assemble(prepare([frame, current]), video(['c', other])).next_actions[0].target_id;
  assert.equal(first(), 'a');
  assert.equal(first('b'), 'c');
  current.action.view = 'stale';
  assert.equal(first(), 'c');
  current.action.view = v.id;
  const previousName = v.entities.c.name;
  v.entities.c.name = '另一条记录';
  assert.equal(first(), 'c');
  v.entities.c.name = previousName;
  for (const label of [undefined, null, 7]) {
    current.current_view.targets.a.label = label;
    assert.equal(first(), 'c');
  }
});

test('三次独立核验可调整过滤顺序，历史和用户标识不进入模型', async () => {
  const history = [1, 2, 3].map(day => {
    const { frame, actual, meta } = results(day);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame } = results(5);
  const expected = prepare([frame]).payload;
  const call = async payload => {
    assert.deepEqual(payload, expected);
    assert.doesNotMatch(JSON.stringify(payload), /local_user|verified_habit|receipt/);
    return { model: 'fixture', proposal: video(['a']) };
  };
  const infer = async rows => (await predict([frame], rows, call)).output;
  assert.equal((await infer(history.slice(1))).next_actions[0].target_id, 'a');
  const ranked = await infer(history);
  assert.equal(ranked.next_actions[0].target_id, 'k5');
  assert.equal(ranked.basis.action, 'verified_habit');
  assert.equal(recentChoices(prepare([frame]), history).leader.hit.support, 3);
  const original = (await infer([])).user_intents[0];
  assert.deepEqual(ranked.user_intents[0], original);
  assert.equal(ranked.next_actions[1].object_id, original.object_id);
  assert.deepEqual(ranked.next_actions[1].intent_ids, [original.id]);
  assert.deepEqual(ranked.next_actions[0].intent_ids, []);
  const modified = prepare([frame], history);
  modified.options.find(o => o.key === 'k5').operation = 'invented';
  assert.throws(() => assemble(modified, video(['a'])), /控件/);
  for (const text of ['暂时无需按播放量排序', '无须排序', '不用按播放量排序', '先别按播放量排序']) {
    const sample = results(5);
    sample.frame.action.region = text;
    assert.equal(learnVerifiedMemory([sample.frame], sample.actual, sample.meta), null, text);
    const result = assemble(prepare([sample.frame], history), video(['a']));
    assert.equal(result.next_actions[0].target_id, 'a', text);
  }
  const ordinary = results(5);
  ordinary.frame.action.region = '语音识别';
  assert.equal(learnVerifiedMemory([ordinary.frame], ordinary.actual, ordinary.meta), null);
  ordinary.v.entities.item.name = ordinary.actual.region = ordinary.frame.action.region;
  assert.ok(learnVerifiedMemory([ordinary.frame], ordinary.actual, ordinary.meta));
  frame.context.user_ref = 'other';
  assert.equal((await infer(history)).next_actions[0].target_id, 'a');
});

test('导航步骤只绑定各自候选地点，未选择分支时不生成后续任务', () => {
  const { frame, v } = observation(1, '公共交通', 'map');
  frame.action.type = 'edit';
  v.page = '搜索列表';
  v.entities.second = { type: '目的地', name: '另一个地点' };
  v.targets = {
    open: tap('详情', 'open_place', 'item'),
    route: tap('路线', 'view_routes', 'item'),
    other: tap('路线', 'view_routes', 'second')
  };
  const rank = (actions, intent = 'other') => assemble(prepare([frame]), { task: 'place_lookup', intent, actions });
  const alt = rank(['open', 'other']);
  assert.equal(alt.next_tasks.length, 0);
  assert.notEqual(alt.next_actions[0].object_id, alt.next_actions[1].object_id);
  assert.deepEqual(alt.next_actions[1].intent_ids, []);
  assert.deepEqual(rank(['open', 'other'], 'call_store').next_tasks, []);
  const direct = rank(['route']);
  assert.deepEqual(direct.next_tasks, []);
  assert.equal(direct.next_actions[0].operation, 'view_routes');
  assert.equal(direct.user_intents[0].intent_type, 'other');
  const ctx = prepare([frame]);
  const requested = assemble(ctx, {
    task: 'place_lookup',
    intent: 'check_route',
    actions: ['route'],
    branch: ctx.branches.find(b => b.via === 'route').key
  });
  assert.equal(requested.next_tasks[0].task_type, 'route_planning');
  assert.equal(requested.next_tasks[0].intent_id, requested.user_intents[0].id);
  Object.assign(frame.action, { type: 'back', view: 'detail' });
  assert.equal(rank(['open', 'route']).next_actions[0].target_id, 'route');
  frame.action.region = '别处';
  assert.equal(rank(['open', 'route']).next_actions[0].target_id, 'open');
});

test('数字键保留输入属性，按键数量和显式请求均不能生成具体动作', () => {
  const { frame, v } = observation(3, '0', 'calc');
  v.targets = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['n' + i, tap(String(i), 'digit', 'item')]));
  const digits = () => prepare([frame]).payload.candidates.filter(c => category(c) === 'input');
  assert.equal(digits().length, 10);
  assert.deepEqual(forecast([frame]).next_actions, []);
  frame.context.explicit_action = { type: 'back' };
  assert.equal(localProposal(prepare([frame])), null);
  assert.deepEqual(forecast([frame]).next_actions, []);
  delete frame.context.explicit_action;
  delete v.targets.n0;
  assert.equal(digits().length, 9);
  assert.ok(digits().every(c => c.target_id !== 'n0'));
  assert.deepEqual(forecast([frame]).next_actions, []);
});
