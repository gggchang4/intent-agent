// Test inputs and scoring keys are constructed separately. Do not import this module in demo/.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ordered = rows => rows.sort((a, b) => digest(a).localeCompare(digest(b)));
const stamp = i => new Date(Date.UTC(2026, 11, 1, 5, 0, i * 2)).toISOString();

export function frame(i, app, page, action, entities = {}, targets = {}) {
  return {
    schema_version: 1, session: 'trial', seq: i, revision: 1, event_at: stamp(i), available_at: stamp(i),
    kind: action ? 'user_action' : 'state_change',
    action: action && { app_id: app, view: 'v' + (i - 1), window: 'w', match: 'event_source', ...action },
    current_view: { app_id: app, app, app_build: '1', id: 'v' + i, window: 'w', page, entities, targets },
    context: { foreground_app_id: app }, system_actions: []
  };
}

// Independent benchmarks cannot supply a live accessibility tree. Use a fixed motor-action
// menu with no information from the next screen. No user, utterance, purpose or typed text.
const motor = { CLICK: 'tap', TYPE: 'edit', SWIPE: 'swipe', PRESS_ENTER: 'enter', PRESS_BACK: 'back' };
export function motorMenu(last) {
  last.current_view.targets = {
    tap: { label: 'Click a control', actions: ['tap'] },
    edit: { label: 'Type in a field', actions: ['edit'] },
    swipe: { label: 'Swipe', actions: ['swipe'] }
  };
  last.system_actions = ['back', 'enter'];
}

export function publicPrefixes() {
  const dir = new URL('cache/capability/act2/ood/', import.meta.url);
  const meta = readFileSync(new URL('../midpoints.jsonl', dir), 'utf8').trim().split('\n')
    .map(JSON.parse).filter(r => r.split === 'ood');
  let position = 0;
  const seen = new Set(), items = [];
  for (const file of readdirSync(dir).sort()) {
    for (const { app, steps } of JSON.parse(readFileSync(new URL(file, dir)))) {
      const { prefixPackages, rawActions } = meta[position++];
      const cut = prefixPackages.length;
      if (rawActions.some((a, i) => steps[i].action !== a)) throw Error('Act2 order mismatch');
      if (cut < 4 || cut > 32 || !app) continue;
      const frames = steps.slice(0, cut).map(({ action, action_description: desc }, i) => {
        const type = motor[action.split('[')[0]];
        const [page, gesture] = desc.split(/,\s*/);
        // Each description starts with the screen BEFORE this action. Hide free-form input.
        const label = type === 'tap' && /^click\b/i.test(gesture) ? gesture.slice(0, 55) : type;
        return frame(i + 1, prefixPackages[i], null, { type, label, region: page.slice(0, 50) });
      });
      if (frames.some(f => !f.action.type || !f.context.foreground_app_id)) continue;
      const key = digest(frames);
      if (seen.has(key)) continue;
      seen.add(key);
      motorMenu(frames.at(-1));
      items.push({ id: key.slice(0, 12), app, group: app, frames, gold: { motor: motor[steps[cut].action.split('[')[0]] } });
    }
  }
  // Frozen ordering hashes the whole row, including the label. Dedupe by input, cap by app.
  const counts = new Map();
  return ordered(items).filter(({ app }) => {
    counts.set(app, (counts.get(app) ?? 0) + 1);
    return counts.get(app) <= 2;
  });
}

// Each world has two competing, independently scripted histories ending on the same screen.
// [artifact, origin/history A, outcome A, origin/history B, outcome B, independent distractor]
const worlds = [
  ['降水等值线', '接收站', '通知栏', '选定协作者', '共享区', '传给协作者', 'share', 'share', 'share',
    '制图页', '调整线宽', '笔刷面板', '继续修订', 'edit', 'input', 'edit', '查看数据源'],
  ['陶片拓印', '保管室', '调阅台账', '查看借出记录', '借阅时间线', '查看当前状态', 'check', 'tracking', null,
    '标签架', '新建说明', '未完成的说明', '填写说明', 'edit', 'input', null, '查找相似纹样'],
  ['声纹样本', '录音室', '混音台', '试听选段', '循环范围', '播放选段', 'listen', 'playback', 'media',
    '样品库', '勾选另一个样本', '双栏检验', '并排比对', 'compare', 'browse', null, '移动到收藏夹'],
  ['堆场通行单', '货栈', '班组通讯录', '选中值班员', '待发送附件', '转发通行单', 'share', 'share', 'message',
    '计费清单', '勾选待付项目', '费用确认', '去收银台', 'purchase', 'checkout', 'payment', '查阅使用说明'],
  ['盲文校样', '排印台', '版次列表', '选中上个版本', '双页对照', '显示差异', 'compare', 'browse', null,
    '校勘页', '框选错字', '待纠正区域', '修改内容', 'edit', 'input', 'edit', '加入阅读列表'],
  ['岩层剖面', '岩芯站', '勘察点', '设为行程终点', '出发地选择', '规划行程', 'navigate', 'plan_route', 'navigation',
    '值班表', '查看联系电话', '号码选择', '拨号', 'call', 'communicate', 'call', '加入离线集'],
  ['光谱切片', '镜检台', '复核队列', '勾选疑点', '批注草稿', '输入批注', 'edit', 'input', null,
    '协同窗口', '选择旁听席', '会前设备检查', '进入语音房', 'attend', 'meeting', 'meeting', '归档到本地'],
  ['频段占用图', '电波台', '素材库', '键入频段', '匹配结果', '检索更多', 'search', 'search', 'search',
    '投递箱', '选择目的地', '待递送项目', '分享副本', 'share', 'share', 'share', '调整配色'],
  ['巡检航点', '调度室', '工作队列', '输入索引号', '关于索引号的匹配项', '继续检索', 'search', 'search', null,
    '值守终端', '选中负责人的分机', '分机详情', '呼叫负责人', 'call', 'communicate', 'call', '显示周边设施'],
  ['节拍标注', '排练间', '排练日志', '选中导入段落', '速度校正', '试听', 'listen', 'playback', 'media',
    '乐谱编辑器', '插入空白小节', '新小节草稿', '编辑小节', 'edit', 'input', 'edit', '生成副本'],
  ['炉温曲线', '窑厂', '仪表巡查', '展开实时数据', '设备状态', '查看实时读数', 'check', 'browse', null,
    '检修小组', '选择接收小组', '待交接材料', '发给小组', 'share', 'share', 'message', '下载历史曲线'],
  ['水下声标', '潜航台', '设备地图', '选择起点坐标', '起点与目的地', '计算航线', 'navigate', 'plan_route', 'navigation',
    '联席工作区', '检查麦克风', '会前等候区', '加入讨论', 'attend', 'meeting', 'meeting', '生成设备清单']
];

const known = { share: 'forward', input: 'compose', search: 'search', playback: 'play', meeting: 'join_conference' };
const tap = (label, object_ref, target_id) => ({ type: 'tap', label, object_ref, target_id });
const item = (type, object_ref) => ({ name: '样本', type, object_ref });
function panel(rows, seed, opaque) {
  return Object.fromEntries(ordered(rows.map(([label, kind], j) => [digest([seed, j]).slice(0, 5), {
    label, entity_ref: 'x', actions: ['tap'], operation: opaque ? 'widget_' + digest([j, seed]).slice(0, 4) : known[kind] ?? 'button'
  }])));
}

export function scripted() {
  const cases = [];
  for (const [index, [type, source, ...fields]] of worlds.entries()) {
    const end = '终端' + (index + 20), artifact = { x: item(type, 'asset') };
    const alternatives = [fields.slice(0, 7), fields.slice(7, 14)];
    const rows = [...alternatives.map(a => [a[3], a[5]]), [fields.at(-1)]];
    const caps = [...new Set([...alternatives.map(a => a[6]).filter(Boolean), 'other', 'media', 'message', 'search'])];
    const apps = Object.fromEntries(ordered(caps.map(cap => ['程序' + digest([index, cap]).slice(0, 5), { capabilities: [cap] }])));
    const appProfiles = { ...apps, [source]: { capabilities: ['other'] } };
    const installedApps = [end, ...Object.keys(appProfiles)];
    for (const [variant, [page, label, after, choice, verb, behavior, cap]] of alternatives.entries()) {
      for (const split of ['novel', 'cross', 'noise']) {
        const targets = panel(rows, [index, split === 'noise'], split === 'novel');
        const frames = [
          frame(1, source, page, tap('打开', 'asset'), artifact),
          frame(2, source, after, tap(label, 'asset'), artifact)
        ];
        if (split === 'noise') {
          frames.push(frame(3, source, after, { type: 'swipe', label: '滚动' }, artifact));
          frames.push(frame(4, source, after, null, artifact));
        }
        const id = split === 'novel' ? source : end;
        frames.push(frame(frames.length + 1, id, type + ' · 预览', tap('打开预览', 'asset'), artifact, targets));
        const destination = split !== 'novel' && cap ? Object.keys(apps).find(k => apps[k].capabilities.includes(cap)) : null;
        cases.push({ id: [index, variant, split].join('-'), group: index, split, frames,
          options: split !== 'novel' ? { installedApps, appProfiles } : {},
          gold: { verb, choice, behavior, destination, local: !cap } });
      }
    }
  }
  return cases;
}

// The last frame, observed names and action labels are identical within each pair.
// Only the opaque identity of the object selected on the first screen changes.
export function identityPairs() {
  const out = [];
  for (const [i, [type, app]] of worlds.entries()) {
    const targets = panel([['比对两件', 'browse'], ['阅读详情', 'browse'], ['删除选择']], [i, 'obj'], true);
    for (const same of [false, true]) {
      const ref = same ? 'y' : 'z';
      const frames = [
        frame(1, app, '待比较列表', tap('选为基准', ref), { x: item(type, ref) }),
        frame(2, app, '目录', { type: 'swipe', label: '下滑' }),
        frame(3, app, '已选对象', tap('查看', 'y'), { x: item(type, 'y') }, targets)
      ];
      out.push({ id: 'ref-' + i + '-' + same, group: i, split: 'reference', frames,
        gold: { verb: same ? 'read' : 'compare', choice: same ? '阅读详情' : '比对两件', behavior: 'browse' } });
    }
  }
  return out;
}

export function development() {
  const samples = [
    ['订单摘要', '自助台', '选择收款方式', '外部钱包', '支付', 'payment'],
    ['设备工单', '管理器', '查看支持热线', '外部拨号器', '拨打号码', 'call'],
    ['节目单', '日历', '预约直播', '播放器选择', '打开播放器', 'media'],
    ['修订稿', '档案室', '选中校样', '只读 · 外部打开', '打开编辑器', 'edit'],
    ['车次卡片', '收藏簿', '选择车站', '地图应用选择', '打开导航', 'navigation'],
    ['讲座入场券', '票夹', '远程入场', '视频客户端选择', '参加会议', 'meeting'],
    ['备忘条', '记事簿', '打开全文', '阅读模式', '翻页', null],
    ['评语', '文摘', '选中段落', '本页编辑', '输入内容', null],
    ['行程表', '班级空间', '打开日程', '日程预览', '查看时间', null],
    ['通知', '便笺', '浏览上周', '全部通知', '下一页', null]
  ];
  return samples.map(([type, source, label, page, choice, cap], i) => {
    const artifact = { x: item(type, 'ref') };
    const targets = panel([[choice], ['收藏'], ['详情']], [i, 'dev'], true);
    const appProfiles = Object.fromEntries(['edit', 'payment', 'call', 'media', 'meeting', 'navigation']
      .map((k, n) => ['d' + n, { capabilities: [k] }]));
    const frames = [frame(1, source, '列表', tap('预览', 'ref'), artifact),
      frame(2, '浏览器', '详细信息', tap('查看', 'ref'), artifact),
      frame(3, '浏览器', page, tap(label, 'ref'), artifact, targets)];
    const destination = Object.keys(appProfiles).find(id => appProfiles[id].capabilities.includes(cap));
    return { id: 'dev-' + i, group: i, frames, options: { installedApps: [source, '浏览器', ...Object.keys(appProfiles)], appProfiles },
      gold: { choice, destination, local: !cap } };
  });
}

// Adversarial directory variants of the development set, never included in test scores.
export function directoryControls() {
  return development().slice(0, 6).flatMap(item => ['missing', 'competing', 'local', 'return'].map(mode => {
    const { frames, id, options, gold, group } = structuredClone(item);
    const { installedApps, appProfiles } = options;
    const provider = appProfiles[gold.destination];
    if (mode === 'missing') installedApps.splice(installedApps.indexOf(gold.destination), 1);
    if (mode === 'competing') {
      installedApps.push('second-provider');
      appProfiles['second-provider'] = provider;
    }
    if (mode === 'local') appProfiles[frames.at(-1).current_view.app_id] = provider;
    if (mode === 'return') {
      frames[0].action.label = '打开引用';
      frames[0].action.conversation_ref = 'source';
      frames[2].action.label = '完成查阅';
      frames[2].current_view.page = '预览结束';
      const controls = Object.values(frames[2].current_view.targets);
      controls.find(c => c.label === '收藏').label = '回到原讨论';
    }
    return { id: id + '-' + mode, group, frames, options, gold: { keep: true } };
  }));
}

export function amexSource() {
  const dir = new URL('./cache/capability/act2/', import.meta.url);
  const read = file => readFileSync(new URL(file, dir), 'utf8');
  const lines = file => read(file).trim().split('\n').map(JSON.parse);
  const seen = new Set(), images = new Set();
  for (const split of ['id', 'ood']) {
    for (const file of readdirSync(new URL(split, dir))) {
      for (const item of JSON.parse(read(split + '/' + file)))
        for (const step of item.steps) images.add(step.image_path);
    }
  }
  const all = lines('../../trajectory-v10/amex-steps.jsonl');
  for (const row of all) if (row.some(s => images.has(s.image))) for (const s of row) seen.add(s.app);
  for (const m of lines('midpoints.jsonl')) {
    seen.add(m.packageName);
    m.prefixPackages.forEach(p => seen.add(p));
  }
  return { all, images, seen };
}

export function unseenApps() {
  const { all, images, seen } = amexSource();
  const byInput = new Map();
  const gesture = { ...motor, TAP: 'tap' };
  for (const row of all) {
    if (row.some(s => images.has(s.image)) || row.at(-1)?.action !== 'TASK_COMPLETE') continue;
    const cut = Math.floor((row.length - 1) / 2);
    const app = row[cut - 1]?.app;
    if (!app || seen.has(app) || !gesture[row[cut]?.action]) continue;
    const visible = row.slice(0, cut);
    const start = visible.findLastIndex(s => s.app !== app) + 1;
    if (cut - start < 3 || cut - start > 32) continue;
    const frames = visible.slice(start).map(({ action, zone }, i) =>
      frame(i + 1, app, null, { type: gesture[action], label: gesture[action], region: zone }));
    if (frames.some(f => !f.action.type)) continue;
    motorMenu(frames.at(-1));
    const id = digest(frames).slice(0, 12);
    if (!byInput.has(id)) byInput.set(id, { id, app, frames, group: app, gold: { motor: gesture[row[cut].action] } });
  }
  const counts = new Map();
  return [...byInput.values()].sort((a, b) => a.id.localeCompare(b.id)).filter(row => {
    counts.set(row.app, (counts.get(row.app) ?? 0) + 1);
    return counts.get(row.app) <= 6;
  });
}

// A different corpus and a different split unit. Retain rare physical gestures.
// Exclude app launch, waits and termination before taking the action midpoint.
export function withheldUsers() {
  const file = new URL('./cache/androidintent.jsonl', import.meta.url);
  const users = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  const gestures = { click: 'tap', scroll: 'swipe', type: 'edit', long_click: 'long_press',
    press_home: 'home', press_recent: 'recent', press_back: 'back' };
  const seen = new Set(), rows = [];
  for (const { events } of users) {
    const possible = [];
    for (const session of Object.values(Object.groupBy(events, x => x.s))) {
      const actions = session.filter(e => gestures[e.y]);
      const cut = Math.floor(actions.length / 2);
      if (cut < 3 || cut > 32) continue;
      const frames = actions.slice(0, cut).map((e, i) =>
        frame(i + 1, 'app-' + e.app, null, { type: gestures[e.y], label: gestures[e.y] }));
      const last = frames.at(-1);
      extendedMenu(last);
      const id = digest(frames).slice(0, 12);
      if (!seen.has(id)) possible.push({ id, group: id, frames, gold: { motor: gestures[actions[cut].y] } });
    }
    possible.sort((a, b) => a.id.localeCompare(b.id));
    if (!possible.length) continue;
    rows.push(possible[0]);
    seen.add(possible[0].id);
  }
  return rows;
}

export function extendedMenu(last) {
  motorMenu(last);
  last.current_view.targets.hold = { actions: ['long_press'], label: 'Long press' };
  last.system_actions = ['back', 'home', 'recent'];
}
