// Project the already validated surfaces. State, captions and field values
// stay separate from the strings used for presentation.
import { contains, overlaps, spatial } from './geometry.mjs';
import { isApp } from '../../observation/visits.mjs';
import { actionArea, scrollArea } from './area.mjs';
import { quote, list } from './text.mjs';

const verbs = {
  tap: '点击', long_press: '长按', back: '返回', home: '回到桌面', recents: '打开最近任务',
  switch_app: '请求切换应用', copy: '复制', enter: '回车', state_change: '画面观测', instruction: '指令记录'
};
const directions = { up: '向上', down: '向下', left: '向左', right: '向右' };
const markNames = { checked: '已勾选', unchecked: '未勾选', selected: '已选中', disabled: '禁用' };
const marks = node => node.state.map(k => markNames[k]).filter(Boolean).join('、');
const pack = parts => parts.filter(Boolean).join('，');
const one = values => values.length === 1 ? values[0] : null;
const unique = values => [...new Set(values)];
const field = node => node.state.includes('editable');
const label = node => node.fields.text || node.fields.description;

function fieldInfo(node) {
  const { text, hint, description } = node.fields;
  const name = node.state.includes('focused') ? '聚焦输入框' : '输入框';
  if (hint && (!text || text === hint)) return { body: name + '提示' + quote(hint), text: hint, hint: true };
  if (text) return { body: name + '显示' + quote(text), text, field: true };
  const note = description ? '，描述' + quote(description) : '';
  return { body: name + '无可读值' + note, text: description };
}

function caption({ text, mark }) {
  return (text ? quote(text) : '无文字') + (mark ? '（' + mark + '）' : '');
}

// A shallow owner with one leaf control may include its passive siblings.
function singleOwner(parent, visible, surface, bounds) {
  if (!parent || parent.can.length || parent.state.length || contains(parent.box, bounds)) return null;
  const parts = surface.children.get(parent.node) ?? [];
  const target = one(parts.filter(node => node.can.length));
  if (!target || !label(target) || field(target) || target.can.includes('swipe') || parts.length < 2) return null;
  for (const [i, node] of parts.entries()) {
    if (!visible.has(node.node) || surface.children.has(node.node) || !contains(parent.box, node.box) ||
        (node !== target && node.state.length) || parts.slice(0, i).some(peer => overlaps(node.box, peer.box))) {
      return null;
    }
  }
  return target;
}

function groupKey(node, visible, surface, bounds) {
  const parent = visible.get(node.parent);
  if (singleOwner(parent, visible, surface, bounds)) return parent.node;
  if (node.can.length || field(node) || !parent || parent.can.includes('swipe') || field(parent) ||
      contains(parent.box, bounds) || !contains(parent.box, node.box)) return node.node;
  const peers = surface.children.get(parent.node) ?? [];
  const ambiguous = peers.some(peer => peer !== node &&
    (overlaps(peer.box, node.box) || (!parent.can.length && peer.can.length)));
  return ambiguous ? node.node : parent.node;
}

function groupLabels(nodes, visible, surface, bounds) {
  const groups = new Map(), fields = [], status = [], words = [];
  for (const node of nodes) {
    if (field(node)) {
      fields.push(node);
      continue;
    }
    const text = label(node), mark = marks(node);
    if (!text && !node.state.includes('checked')) continue;
    const id = groupKey(node, visible, surface, bounds);
    const owner = visible.get(id);
    const control = owner.can.includes('tap') || owner.can.includes('long_press');
    const group = groups.get(id) ?? { control, values: [] };
    groups.set(id, group);
    // Deduplicate only within a single interactive control.
    if (control && group.values.some(item => item.text === text && item.mark === mark)) continue;
    group.values.push({ text, mark });
    if (mark && mark !== '禁用' && mark !== '未勾选') {
      status.push({ body: mark + (text ? quote(text) : '（无文字）'), text });
    } else if (text) words.push(text);
  }
  return { groups, fields, status, words };
}

export function screen(surface, hidden) {
  const { ui } = surface;
  const bounds = [0, 0, ...ui.size];
  const masks = [...ui.overlay, ...(ui.ime ?? [])];
  const unavailable = hidden ? '内容已隐去' : ui.kind === 'no_window' ? '未取得窗口'
    : ui.kind === 'shifted' ? '控件树错位' : !ui.nodes.length ? '未取得有效控件树' : null;
  if (unavailable) return { unavailable, detail: unavailable, tokens: [], captions: new Set() };

  const clear = surface.nodes.filter(node => !masks.some(box => overlaps(node.box, box))).sort(spatial);
  const nodes = clear.filter(node => contains(bounds, node.box));
  const visible = new Map(nodes.map(node => [node.node, node]));
  const { groups, fields, status, words } = groupLabels(nodes, visible, surface, bounds);

  // Clipped values are display records only. They are not field matches or geometry.
  const edge = clear.filter(n => !contains(bounds, n.box) && (label(n) || (field(n) && n.fields.hint)));
  const partial = n => '边界不完整，节点记录' +
    (field(n) ? fieldInfo(n).body : caption({ text: label(n), mark: marks(n) }));
  const title = ui.title || surface.frame.current_view.page;
  const fixed = [];
  if (isApp(ui.app_id)) fixed.push({ body: '前台' + quote(ui.app_id), text: ui.app_id });
  if (title) fixed.push({ body: '窗口标题' + quote(title), text: title });
  if (ui.modal) fixed.push({ body: '有弹窗' });
  if (ui.ime?.length) fixed.push({ body: '键盘可见' });
  fixed.push(...fields.map(fieldInfo));
  const tokens = fixed.filter(item => item.text);
  for (const node of edge.filter(field)) fixed.push({ body: partial(node), text: fieldInfo(node).text });

  const detail = fixed.map(item => item.body);
  for (const { control, values } of groups.values()) {
    for (const { text } of values) if (text) tokens.push({ text });
    const name = control ? '控件' : values.length > 1 ? '同组' : '可见';
    detail.push(name + values.map(caption).join('、'));
  }
  detail.push(...edge.filter(n => !field(n)).map(partial));
  const empty = !title && !status.length && !words.length && !fields.length && !edge.some(field)
    ? (nodes.some(n => n.can.length) ? '无可读文字，有可操作控件' : '无可读文字') : null;
  if (empty) detail.push(empty);

  const captions = new Set(tokens.map(word => word.text));
  for (const node of edge) captions.add(field(node) ? fieldInfo(node).text : label(node));
  return { surface, visible, fields, edge, fixed, status, words, empty, tokens, captions, detail: detail.join('\n') };
}

function elapsed(before, now) {
  if (!before || now.ui.clock === 'ordinal' || before.ui.clock !== now.ui.clock) return '';
  const time = Date.parse(now.frame.event_at);
  const duration = time - Date.parse(before.frame.event_at);
  return duration > 0 && Date.parse(before.frame.available_at) <= time ? duration + ' ms' : '';
}

function siblingLabels(previous, area) {
  const { visible, surface } = previous;
  const node = visible.get(area.node), parent = visible.get(node?.parent);
  if (!node || singleOwner(parent, visible, surface, [0, 0, ...surface.ui.size]) !== node) return [];
  if (surface.nodes.some(peer => peer !== parent && !contains(peer.box, parent.box) &&
      peer.parent !== parent.node && overlaps(peer.box, node.box))) return [];
  return unique(surface.children.get(parent.node).filter(peer => peer !== node && label(peer) &&
    label(peer) !== area.label).sort(spatial).map(label));
}

function tap(previous, event, verb) {
  const area = actionArea(previous?.surface, event);
  if (!area || area.status === 'conflict' || area.source === 'keyboard') {
    return { action: verb + (area?.status === 'conflict' ? '，目标冲突' : '，目标未知') };
  }
  const direct = ['verified', 'candidate'].includes(area.status) &&
    ['text', 'description', 'descendant', 'verified'].includes(area.labelSource) ? area.label : null;
  const local = unique(area.items.filter(item => item.node !== area.labelNode &&
    (item.source === 'text' || !previous.visible.get(item.node)?.fields.text)).map(item => item.text));
  const editable = area.status === 'candidate' && area.state.includes('editable') && previous.visible.has(area.node);
  const target = direct ? quote(direct) : editable ? '输入框' : null;
  const order = direct && !direct.includes('〔隐去〕') && area.count > 1
    ? '（同文第' + area.ordinal + '/' + area.count + '项）' : '';
  if (order && !local.length && area.node != null && event.association.candidates?.length === 1) {
    local.push(...siblingLabels(previous, area));
  }
  const state = marks(area);
  const what = target ? (area.status === 'verified' ? '已核实' : '候选') + target + order : '，目标未知';
  const action = pack([verb + what + (state ? '（' + state + '）' : ''),
    local.length && (target ? '同区' : '候选区域') + list(local)]);
  return { action, direct, local, source: previous.surface.ui.seq, node: area.node,
    mentioned: [direct, local.length === 1 && local[0]] };
}

export function gesture(event, previous, surface, hidden, clockBefore) {
  if (hidden) return { action: '受保护的观测' };
  const { kind, input, direction, requested_app, source_text } = event;
  const verb = verbs[kind] ?? '其他操作';
  if (kind === 'edit') {
    const fields = previous ? [...previous.fields, ...previous.edge.filter(field)] : [];
    const focus = one(fields.filter(node => node.state.includes('focused')));
    const info = focus && fieldInfo(focus);
    const prior = focus && '操作前' + (previous.visible.has(focus.node) ? '' : '节点记录（边界不完整）') + info.body;
    return { action: pack([input ? '记录输入' + quote(input) : '编辑（内容未知）', prior]),
      input, mentioned: [input, info?.text] };
  }
  if (kind === 'wait') return { action: ('等待 ' + elapsed(clockBefore, surface)).trim() };
  if (kind === 'swipe') {
    const area = scrollArea(previous?.surface, event);
    const scoped = area && previous.visible.has(area.node);
    return { action: (directions[direction] ?? '') + '滑动' + (scoped ? '，记录点在可滚动区' : '') };
  }
  if (kind === 'tap' || kind === 'long_press') return tap(previous, event, verb);
  return { action: pack([verb, source_text && '来源' + quote(source_text),
    requested_app && '请求目标' + quote(requested_app)]), mentioned: [source_text, requested_app] };
}
