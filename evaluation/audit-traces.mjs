// Controlled mechanism checks. Future choices and intended endpoints stay outside frames.
import { frame } from './prefixes.mjs';
import { primaryCases } from '../tests/fixtures/cases.mjs';
import { extraCases } from '../tests/fixtures/cases-extra.mjs';
import { holdoutCases } from '../tests/fixtures/holdout.mjs';

export const scripts = [...primaryCases, ...extraCases, ...holdoutCases];

export function traces(episodes = {}) {
  const rows = [];
  function trace(id, type, name, steps) {
    const frames = [];
    for (const [i, [app, page, ref, tag, via, labels, verb, weak]] of steps.entries()) {
      const last = frames.at(-1)?.current_view;
      const control = last?.targets[via];
      const action = control ? { type: 'tap', label: control.label, target_id: via, app_id: last.app_id,
        view: last.id, match: weak ? 'hit_test' : 'event_source' } : via ? { type: via, label: via } : null;
      const entities = { x: { type, name, ...(ref && { object_ref: ref }) } };
      const targets = Object.fromEntries(labels.map((label, k) => ['n' + k, { label, actions: ['tap'], entity_ref: 'x' }]));
      const f = frame(i + 1, app, page, action, entities, targets);
      if (tag) f.context.task_ref = tag;
      if (i && !via) f.current_view = structuredClone(last);
      frames.push(f);
      if (verb) {
        const target = steps[i + 1][4];
        if (!f.current_view.targets[target]) throw Error('Missing scripted action');
        rows.push({ id: id + '-' + f.seq, group: id, frames: [...frames],
          gold: { motor: 'tap', control: target, verbs: verb.split('/') } });
      }
    }
    episodes[id] = frames;
  }

  // Same display name, distinct references. Interrupt a marking operation, then resume it.
  trace('interleave', '声纹切片', '雨季', [
    ['索引', '片段', 'X', 'A', 'swipe', ['制作标记', '试听']],
    ['索引', '定位', 'X', null, 'n0', ['试听', '选取区间', '标记目录'], 'edit/create'],
    ['波形', '区间', 'X', 'A', 'n1', ['设置标记', '重置', '缩放']],
    ['音源', '另一段录音', 'Y', 'B', 'swipe', ['目录', '试听', '说明'], 'listen/play'],
    ['音源', '播放', 'Y', null, 'n1', ['暂停', '下一个']],
    ['波形', '区间', 'X', 'A', 'back', ['设置标记', '重置', '缩放'], 'edit/create'],
    ['波形', '标记预览', 'X', null, 'n0', ['删除', '重命名', '保存修改'], 'save'],
    ['波形', '已存储', 'X', 'A', 'n2', []]
  ]);

  // A competing task for the same object, an ambiguous tap, explicit withdrawal and return.
  trace('correction', '制版样张', '初版', [
    ['版房', '校样', 'P', 'A', 'swipe', ['标注', '输出样张', '预览']],
    ['版房', '输出参数', 'P', 'A', 'n1', ['纸张', '输出', '检查颜色'], 'check'],
    ['版房', '颜色', 'P', 'B', 'n2', ['重置', '试色', '返回'], 'adjust'],
    ['版房', '试色', 'P', null, 'n1', ['恢复', '套用']],
    ['版房', '校样', 'P', 'B', 'task_cancelled', ['标注', '输出样张', '预览']],
    ['版房', '输出参数', 'P', 'A', 'n1', ['纸张', '输出', '检查颜色'], 'create'],
    ['版房', '输出预览', 'P', null, 'n1', ['修改', '存为副本', '取消'], 'save'],
    ['版房', '副本', 'P', 'A', 'n1', []]
  ]);

  // Missing identity, weak coordinate matches, then an observed change in direction.
  trace('weak', '栽培日志', '窗台', [
    ['温室', '播种记录', null, null, 'swipe', ['按月份', '对照', '照片']],
    ['温室', '对照', null, null, 'n1', ['选去年', '图例', '返回'], 'compare', true],
    ['温室', '对照两年', null, null, 'n0', ['导出', '放大', '返回'], null, true],
    ['温室', '播种记录', null, null, 'n2', ['按月份', '对照', '照片'], 'browse', true],
    ['相册', '照片', null, null, 'n2', ['移动', '查看原图', '筛选'], 'open', true],
    ['相册', '原图', null, null, 'n1', [], null, true]
  ]);

  // Same view refreshed twice, followed by a real click and a task boundary.
  trace('refresh', '格点草图', '样本', [
    ['刻印', '草图', 'J', 'T', 'swipe', ['清空', '调整尺寸', '收藏']],
    ['刻印', '尺寸', 'J', 'T', 'n1', ['比例', '恢复默认', '应用']],
    ['刻印', null, null, 'T', null, []],
    ['刻印', null, null, 'T', null, [], 'adjust'],
    ['刻印', '尺寸预览', 'J', null, 'n2', ['撤销', '保存', '放大'], 'save'],
    ['刻印', '草图', 'J', null, 'n1', ['清空', '调整尺寸', '收藏']],
    ['刻印', '列表', 'J', 'T', 'task_completed', []]
  ]);
  return rows;
}
