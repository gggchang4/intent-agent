// Geometry can add a positional caption, never a new target or a successful action.
// All coordinates, labels and states in this module come from the preceding surface.
import { containsPoint, inside, overlapsX, overlapsY, overlaps, hitChain } from './geometry.mjs';

const width = node => node.box[2] - node.box[0];
const height = node => node.box[3] - node.box[1];
const sameBox = (a, b) => a.box.every((v, i) => v === b.box[i]);
const order = (a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0];
const blocked = node => node.state.includes('editable') || node.state.includes('disabled');
const scrolls = node => node.can.includes('swipe');
const passive = node => !node.can.length && !node.state.length;
const unknownReasons = new Set(['no_control', 'unnamed_region', 'large_container']);

function mark(node) {
  if (node.state.includes('checked')) return '已勾选';
  if (node.state.includes('unchecked')) return '未勾选';
  if (node.state.includes('selected')) return '已选中';
  return null;
}

function caption({ fields }) {
  const value = fields.text || fields.description;
  return value && value !== fields.hint && !value.includes('〔隐去〕') ? value : null;
}

function eligible(surface, event, motion) {
  if (!surface || !motion || motion.gap || motion.protected || motion.source !== surface.ui.seq ||
      motion.seq !== surface.ui.seq + 1 || event?.seq !== motion.seq || event.kind !== motion.kind ||
      !['tap', 'long_press'].includes(event.kind)) return false;

  const link = event.association;
  return link?.source === 'geometry' && (link.status === 'candidate' ||
    (link.status === 'unknown' && unknownReasons.has(link.reason)));
}

// Permit small rendering overhangs at parent edges only. The actual point
// must belong to every node of one unambiguous chain reaching the root.
function fitsParent(child, parent) {
  return [0, 1].every(axis => {
    const start = Math.max(child.box[axis], parent.box[axis]);
    const end = Math.min(child.box[axis + 2], parent.box[axis + 2]);
    return end - start >= 0.95 * (child.box[axis + 2] - child.box[axis]);
  });
}

function hitPath(surface, point) {
  const path = hitChain(surface, point);
  if (!path.length || path.at(-1).parent !== null) return null;
  for (const [i, node] of path.entries()) {
    if (blocked(node) || (node.state.includes('focused') && !scrolls(node))) return null;
    if (i && !fitsParent(path[i - 1], node)) return null;
  }
  return path;
}

function locate(surface, { point, association }, motion) {
  const { ui, nodes, children, map } = surface;
  const [w, h] = ui.size;
  const screen = [0, 0, w, h];
  const masks = [...ui.overlay, ...(ui.ime ?? [])];
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
      !containsPoint(screen, point) || masks.some(box => containsPoint(box, point))) return null;

  const path = hitPath(surface, point);
  if (!path || association.candidates?.some(id => !path.includes(map.get(id)))) return null;

  const candidate = association.status === 'candidate';
  const ref = candidate ? association.target : association.region;
  const target = map.get(ref?.node);
  if (candidate || association.reason === 'unnamed_region') {
    // Require the native surface's actual box reference, not just equal coordinates.
    if (!target || target.node !== motion.node || ref.box !== target.box ||
        !target.can.includes(motion.kind) || !path.includes(target)) return null;
  }

  const clear = node => !blocked(node) && !node.state.includes('focused') &&
    inside(node.box, screen) && !masks.some(box => overlaps(node.box, box));
  if (!clear(path[0]) || (target && !clear(target))) return null;
  return {
    nodes, path, target, leaf: path[0], parent: target && map.get(target.parent),
    placeholder: ref?.placeholder, clear, parts: node => children.get(node.node) ?? [],
    compact: node => width(node) * height(node) <= 0.65 * w * h,
    isRow: node => height(node) <= 0.12 * h,
    isCard: node => height(node) <= 0.24 * h
  };
}

// A caption may inherit a nearby toggle's state only if the entire row has
// one explicit, unlabelled control and no overlapping branch.
function rowState({ leaf, target, path, nodes, parts, isRow, clear }) {
  if (!target || leaf.parent !== target.node || !passive(leaf) || !isRow(target) ||
      scrolls(target) || mark(target)) return null;
  const row = parts(target);
  const controls = row.filter(node => !passive(node));
  if (controls.length !== 1) return null;
  const toggle = controls[0];
  if (!mark(toggle) || toggle.words.length || overlaps(leaf.box, toggle.box)) return null;
  if (row.some(node => !clear(node) || !inside(node.box, target.box) || parts(node).length ||
      scrolls(node) || (node !== leaf && overlaps(node.box, leaf.box)))) return null;
  if (nodes.some(node => !path.includes(node) && !row.includes(node) && overlaps(node.box, toggle.box))) return null;
  return mark(toggle);
}

function pointedLabel({ leaf, path, parts, clear, compact }) {
  let pointed = leaf;
  for (const parent of path.slice(1)) {
    if (caption(pointed) || parts(parent).length !== 1 || !sameBox(parent, pointed) ||
        !clear(parent) || parent.can.some(action => action !== 'swipe')) break;
    pointed = parent;
  }
  return caption(pointed) && !scrolls(pointed) && compact(pointed) ? pointed : null;
}

// An unnamed row can have a side action only with multiple aligned labels.
function describesRow(fields, controls) {
  if (controls.length > 1 || (controls.length && fields.length < 2)) return false;
  if (controls.some(control => fields.some(field => overlapsX(control.box, field.box)))) return false;
  return fields.every(field => field.box[0] === fields[0].box[0]);
}

// Equal footprints can be separate tiles. A caption above the action can
// describe it only if the enclosing card itself is actionable.
function describesChild(target, group, peers, fields, controls, row) {
  if (controls.length) return false;
  if (peers.some(node => node !== target && node.role === target.role &&
      width(node) === width(target) && height(node) === height(target))) return false;
  return fields.every(field => field.box[3] <= target.box[1]
    ? group.can.length > 0
    : row && overlapsY(field.box, target.box));
}

function nearbyFields(context, group) {
  const { target, nodes, path, parts, clear, compact, isRow, isCard } = context;
  if (!group || !clear(group) || scrolls(group) || !compact(group) ||
      !isCard(group) || !inside(target.box, group.box)) return null;
  const peers = parts(group);
  if (!peers.length || peers.length > 8 || peers.some(node => !inside(node.box, group.box) ||
      !clear(node) || scrolls(node) || (node !== target && node.state.length))) return null;

  const fields = peers.filter(node => node !== target && !node.can.length && !parts(node).length && caption(node));
  if (!fields.length) return null;
  const top = Math.min(target.box[1], ...fields.map(field => field.box[1]));
  if (peers.some(node => node !== target && !node.can.length && parts(node).length && node.box[3] > top)) return null;
  // An off-point caption can be hidden by a sibling or a different branch.
  for (const field of fields) {
    if (peers.some(node => node !== field && overlaps(node.box, field.box))) return null;
    if (nodes.some(node => node !== field && !path.includes(node) && overlaps(field.box, node.box))) return null;
  }

  const controls = peers.filter(node => node !== target && node.can.length);
  const matches = group === target
    ? isRow(group) && describesRow(fields, controls)
    : describesChild(target, group, peers, fields, controls, isRow(group));
  return matches ? fields.sort(order) : null;
}

export function ownerCue(surface, event, motion) {
  if (!eligible(surface, event, motion)) return null;
  const context = locate(surface, event, motion);
  if (!context) return null;
  const { leaf, target, parent, placeholder, compact, isRow } = context;
  const known = [motion.direct, placeholder, ...(motion.local ?? [])].filter(Boolean);
  const seen = new Set(known.map(text => text.trim()));
  function cue(kind, nodes, state = null) {
    const labels = [];
    for (const node of nodes) {
      const text = caption(node);
      if (!text || seen.has(text.trim())) continue;
      labels.push(text);
      seen.add(text.trim());
    }
    return labels.length ? { labels, state, kind } : null;
  }

  const pointed = motion.direct ? null : pointedLabel(context);
  if (pointed) {
    // A resolved row is terminal even when its caption is already known.
    const state = pointed === leaf && rowState(context);
    if (state) return cue('同排选项', [leaf], state);
    const result = cue('触点处候选区域', [pointed], pointed === target ? null : mark(pointed));
    if (result) return result;
  }
  if (!target || scrolls(target) || !compact(target) || !inside(leaf.box, target.box)) return null;
  for (const group of [target, parent]) {
    const fields = nearbyFields(context, group);
    if (!fields) continue;
    const kind = !motion.direct ? '候选区域' : isRow(group) ? '同一行' : '同一卡片';
    const result = cue(kind, fields);
    if (result) return result;
  }
  return null;
}
