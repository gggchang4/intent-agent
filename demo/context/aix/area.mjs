// Optional, frame-local projection of an executed gesture onto its predecessor.
// The association owns the status and the label. Area text never supplies either.
import { semanticRegion } from './region.mjs';
import { contains, containsPoint, hitChain, overlaps, spatial } from './geometry.mjs';

const blocked = n => n.state.some(s => s === 'editable' || s === 'focused' || s === 'disabled');
const fields = ['text', 'description'];

// The pre-existing direct hit may be named by a single owned descendant.
// Check its source before displaying it, especially for hidden or editable rows.
function direct(area, surface, target, ref, visible) {
  area.node = target.node;
  area.state = [...target.state];
  if (!ref.label || !visible(target)) return;
  if (ref.source === 'resource') {
    area.label = ref.label;
    area.labelSource = 'resource';
    return;
  }
  const terms = ref.terms ?? [ref.label];
  const pending = [target];
  for (const item of pending) {
    if (item !== target && (item.can.length || !visible(item) ||
        !contains(surface.map.get(item.parent).box, item.box))) continue;
    const source = [...fields, 'hint', 'tooltip'].find(k => terms.includes(item.fields[k]));
    if (source) {
      area.label = item.fields[source];
      area.labelSource = item !== target && fields.includes(source) ? 'descendant' : source;
      area.labelNode = item.node;
      return;
    }
    if (ref.source === 'descendant') pending.push(...(surface.children.get(item.node) ?? []));
  }
}

// Ordinals refer only to visible controls with the same role and caption in
// this frame. Count a caption once at its interactive owner, not again at a
// child text node. Overlapping controls have no defensible spatial ordinal.
function disambiguate(area, surface, target, kind, visible) {
  if (area.labelNode == null) return;
  if (!['text', 'description', 'descendant'].includes(area.labelSource)) return;
  const candidates = new Set();
  for (const n of surface.records) {
    if (!fields.some(k => n.fields[k] === area.label) || !visible(n)) continue;
    let owner = n;
    while (!owner.can.length) {
      const parent = surface.map.get(owner.parent);
      if (!parent || !visible(parent) || !contains(parent.box, owner.box)) break;
      owner = parent;
    }
    if (owner.role !== target.role || !owner.can.includes(kind)) continue;
    if (owner !== n && owner.words.length) continue;
    if (owner !== n) {
      // Match describe() on an unnamed owner with one unique passive label.
      const parts = [owner];
      for (const part of parts)
        for (const c of surface.children.get(part.node) ?? []) if (!c.can.length) parts.push(c);
      if (parts.some(p => p.words.some(w => w !== area.label))) continue;
    }
    candidates.add(owner);
  }
  if (candidates.size < 2 || !candidates.has(target)) return;
  const ordered = [...candidates].sort(spatial);
  for (const [i, row] of ordered.entries()) {
    for (let j = i + 1; j < ordered.length && ordered[j].box[1] < row.box[3]; ++j)
      if (overlaps(row.box, ordered[j].box)) return;
  }
  area.ordinal = ordered.indexOf(target) + 1;
  area.count = ordered.length;
}

// An accessibility group sometimes supplies its own description above
// several separate passive leaves. Use only that on-point caption, and
// only if all descendants are contained, visible, disjoint and passive.
function passiveGroup(surface, path, visible) {
  for (const root of path) {
    if (root.can.length || !visible(root)) break;
    const children = surface.children.get(root.node) ?? [];
    if (children.length < 2 || !fields.some(k => root.fields[k])) continue;
    const [l, t, r, b] = root.box;
    const [width, height] = surface.ui.size;
    if ((r - l) * (b - t) > 0.65 * width * height) return;
    const pending = [root];
    for (const n of pending) {
      const parts = surface.children.get(n.node) ?? [];
      for (const [i, part] of parts.entries()) {
        if (part.can.length || part.state.length || !visible(part) || !contains(n.box, part.box) ||
            parts.some((peer, j) => j < i && overlaps(peer.box, part.box))) return;
        pending.push(part);
      }
    }
    return root;
  }
}

// Recover the smallest common owner and provenance of the region captions.
// Search only the hit subtree and its enclosing path. The same word on a
// different card cannot supply its node, selection state or description.
function captions(area, surface, path, start, accepted, visible) {
  const seen = new Set(), rows = [];
  const wanted = new Set(accepted);
  let branch;
  for (const root of path.slice(start)) {
    if (!visible(root) || root.can.includes('swipe')) break;
    const pending = [root];
    for (const n of pending) {
      if (n !== root && (n === branch || n.can.length || !visible(n))) continue;
      if (fields.some(k => wanted.has(n.fields[k]))) {
        rows.push(n);
        for (const key of fields) if (wanted.has(n.fields[key])) seen.add(n.fields[key]);
      }
      pending.push(...(surface.children.get(n.node) ?? []));
    }
    if (seen.size === wanted.size) {
      for (const n of rows.sort(spatial)) {
        const local = new Set();
        for (const source of fields) {
          const text = n.fields[source];
          if (wanted.has(text) && !local.has(text)) {
            area.items.push({ node: n.node, source, text });
            local.add(text);
          }
        }
      }
      return;
    }
    if (area.node == null) break;
    branch = root;
  }
}

// A sampled swipe coordinate is not a path. Only name a scrollable container
// when exactly one such container covers this point. Never borrow a list item.
export function scrollArea(surface, event) {
  if (!surface || event?.kind !== 'swipe' || !event.point) return null;
  const { ui } = surface, { point } = event;
  if (!containsPoint([0, 0, ...ui.size], point) ||
      [...ui.overlay, ...(ui.ime ?? [])].some(box => containsPoint(box, point))) return null;
  const hits = surface.records.filter(n => n.can.includes('swipe') && containsPoint(n.box, point));
  if (hits.length !== 1 || blocked(hits[0])) return null;
  return hits[0];
}

export function actionArea(surface, event) {
  const a = event?.association;
  if (!surface || !a || (event.kind !== 'tap' && event.kind !== 'long_press')) return null;
  const area = {
    status: a.status, source: a.source ?? 'unknown',
    node: null, state: [], label: null, labelSource: null, labelNode: null,
    ordinal: null, count: null, items: []
  };
  if (a.status === 'verified') {
    area.label = a.label ?? null;
    if (area.label) area.labelSource = 'verified';
    return area;
  }
  if (a.source !== 'geometry' || a.status === 'conflict') return area;
  const { point } = event, { ui } = surface;
  const view = [0, 0, ...ui.size], masks = [...ui.overlay, ...(ui.ime ?? [])];
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
      !containsPoint(view, point) || masks.some(box => containsPoint(box, point))) return area;
  const visible = n => !blocked(n) && contains(view, n.box) && !contains(n.box, view) &&
    !masks.some(box => overlaps(box, n.box));
  const ref = a.status === 'candidate' ? a.target : a.reason === 'unnamed_region' ? a.region : null;
  const target = surface.map.get(ref?.node);
  if (ref) {
    if (!target || ref.box !== target.box || !target.can.includes(event.kind) || !containsPoint(target.box, point))
      return area;
    direct(area, surface, target, ref, visible);
  } else if (a.reason !== 'no_control') return area;

  const path = hitChain(surface, point);
  if (path.some((node, i) => blocked(node) || (i && !contains(node.box, path[i - 1].box)))) return area;
  if (!path.length || (target && !path.includes(target))) return area;
  if (target) disambiguate(area, surface, target, event.kind, visible);
  const words = semanticRegion(surface, a, path, target, view, masks);
  if (words?.length) {
    const start = target ? path.indexOf(target) : path.findIndex(n => fields.some(k => words.includes(n.fields[k])));
    if (start >= 0) captions(area, surface, path, start, words, visible);
  } else if (!target) {
    const group = passiveGroup(surface, path, visible);
    if (group) {
      for (const source of fields) {
        const text = group.fields[source];
        if (text && !area.items.some(item => item.text === text)) {
          area.items.push({ node: group.node, source, text });
        }
      }
    }
  }
  return area;
}
