// Each turn supplies an entire simulated proposal. No earlier prediction
// is injected into the next observation or used to construct the reply.
import { screen, goal, proposal } from './state.mjs';

const tap = { type: 'tap' };
export const reading = (prev, words) => screen(prev, { app: 'reader', words, action: tap });
export const reader = { task: 'content_browse', action: 'read', object_type: 'content' };
export const travel = '用户可能想规划一次云南自驾游。';
export const report = '用户可能在准备项目汇报。';

export function turn(frames, { task, action, object_type }, scene, evidence, ...descriptions) {
  const goals = descriptions.map(description => goal(action, evidence, { object_type, description }));
  const reply = proposal([frames.at(-1).seq], goals, { task, scene_description: scene });
  return { frames, reply };
}

function restaurants() {
  const profile = { task: 'place_lookup', action: 'search', object_type: 'location' };
  const chat = screen(null, { app: 'chat', tag: 'dinner', words: '大家周末聚餐，帮忙选一家餐厅吧', action: tap });
  const frames = [chat, screen(chat, { app: 'map', tag: 'map', words: '餐厅搜索结果', action: { type: 'switch_app' } })];
  return [
    ['详情', [1, 3], '用户可能想为周末聚餐挑选餐厅。'],
    ['评价', [1, 3, 4], '用户可能在找适合周末聚餐的餐厅。'],
    ['环境', [1, 3, 4, 5], '用户可能想选一家适合周末聚餐的餐厅。']
  ].map(([section, evidence, text]) => {
    frames.push(screen(frames.at(-1), { app: 'map', tag: 'map', words: '松风餐厅 ' + section, action: tap }));
    return turn([...frames], profile, '用户正在查看松风餐厅的' + section + '。', evidence, text);
  });
}

function pages(before, first, after, next) {
  const a = reading(null, before), b = reading(a, after);
  return [
    turn([a], reader, '用户正在阅读' + before + '。', [1], first),
    turn([a, b], reader, '用户正在阅读' + after + '。', [1, 2], next)
  ];
}

export const macroExamples = [
  { topic: '聚餐选址', turns: restaurants() },
  { topic: '云南自驾', turns: pages('云南自驾攻略', travel, '云南自驾沿途路况', '用户可能在安排云南自驾旅行。') },
  { topic: '项目汇报', turns: pages('项目汇报提纲', report, '项目周报与进度总结', '用户可能想为项目汇报做准备。') }
];
