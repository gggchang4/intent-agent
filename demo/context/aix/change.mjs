import { excerpt, list, key } from './text.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const identity = value => value.body ?? value;

// Multiset subtraction preserves the order and multiplicity of repeated labels.
function minus(current, previous) {
  const counts = new Map();
  for (const value of previous) {
    const id = identity(value);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return current.filter(value => {
    const id = identity(value);
    const remaining = counts.get(id);
    if (!remaining) return true;
    counts.set(id, remaining - 1);
    return false;
  });
}

function sample(words, limit) {
  const values = [];
  let remaining = 192;
  let clipped = false;
  for (const word of words.slice(0, limit)) {
    const chars = Array.from(word);
    const size = Math.min(remaining, 64);
    if (chars.length > size && size < 12) break;
    const text = chars.length <= size ? word : chars.slice(0, size - 1).join('') + '…';
    values.push(text);
    remaining -= Array.from(text).length;
    clipped ||= text !== word;
  }
  return { values, total: words.length, clipped: clipped || values.length !== words.length };
}

function sameTree(before, after) {
  return after.tree_bytes === 'same' && after.image_bytes === 'changed' &&
    same(before.nodes, after.nodes) && same(before.overlay, after.overlay) && same(before.ime, after.ime);
}

export function change(previous, current, step, anchor, reset, seen, mentioned, displayed) {
  if (current.unavailable) return { effect: current.unavailable };
  const { event, delta } = step;
  const { ui } = current.surface;
  const notes = [];
  const result = next => ({ effect: notes.join('，'), anchor: next });
  function add(item) {
    notes.push(item.body);
    if (item.text) mentioned.add(item.text);
  }
  function show(verb, selection, complete) {
    const { text, chosen } = excerpt(selection, event.kind, complete, seen);
    notes.push(verb + text);
    if (chosen.length === 1) mentioned.add(chosen[0]);
    if (verb !== '消失') for (const word of chosen) displayed.add(key(word));
  }

  if (previous && delta?.modal) notes.push(delta.modal === 'appeared' ? '出现弹窗' : '弹窗消失');
  if (previous && delta?.keyboard) notes.push(delta.keyboard === 'appeared' ? '键盘弹出' : '键盘收起');
  const fixed = reset || event.kind === 'edit' ? current.fixed : minus(current.fixed, previous.fixed);
  // Exclude only repeated modal/keyboard annotations. Separate controls
  // may legitimately display the very same value.
  const transitions = new Set(notes);
  for (const item of fixed) {
    if (!transitions.has(item.body) && !(delta?.keyboard && item.body === '键盘可见')) add(item);
  }
  if (!reset && sameTree(previous.surface.ui, ui)) notes.push('图像字节变化，控件树相同，结果未确认');
  if (current.empty) {
    notes.push(current.empty);
    return result();
  }

  const screenKey = JSON.stringify([ui.app_id, ui.window, ui.size, current.detail]);
  if (!reset && !notes.length && anchor?.key === screenKey) {
    notes.push('可读信息同[' + String(anchor.seq).padStart(2, '0') + ']');
    return result(anchor);
  }

  const status = reset ? current.status : minus(current.status, previous.status);
  for (const item of status) add(item);
  const added = reset ? current.words : minus(current.words, previous.words);
  const removed = reset ? [] : minus(previous.words, current.words);
  // Prefer a complete short screen if it costs little more than the patch.
  const full = reset || !previous.words.length || added.length === current.words.length ||
    (added.length > 0 && !sample(current.words, 10).clipped &&
      Buffer.byteLength(list(current.words)) <= 1.35 * Buffer.byteLength(list(added)));
  const shown = sample(full ? current.words : added, 10);
  const lost = !shown.values.length && !added.length && removed.length && !notes.length
    ? sample(removed, 3) : null;
  const complete = full && !shown.clipped && !lost?.clipped && !current.edge.length &&
    same(fixed, current.fixed) && same(status, current.status);
  if (shown.values.length) show(full ? '可见' : '新见', shown, complete);
  if (lost) show('消失', lost, true);

  const equal = previous && previous.detail === current.detail;
  if (!notes.length) {
    if (equal) notes.push('可读信息未变');
    else if (current.words.length) show('后屏可见', sample(current.words, 4), complete);
    else {
      const items = [...current.fixed, ...current.status];
      notes.push('后屏可见' + items.map(item => item.body).join('，'));
      for (const item of items) if (item.text) mentioned.add(item.text);
    }
  }
  // An abbreviated view cannot serve as the target of a later reference.
  return result(complete ? { key: screenKey, seq: event.seq } : !reset && equal ? anchor : null);
}
