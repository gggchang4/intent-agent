// Local to the pre-action tree. A semantic region supplements the
// direct hit, never supplies a control label or an object identity.
import { inside, overlaps, spatial } from './geometry.mjs';

const caption = n => [n.fields.text, n.fields.description].filter(Boolean);
// Use just the touched passive caption or its single-owner wrapper.
// Never look for the nearest off-point text, infer an action or read
// hints, keyboard keys, resource names or editable field contents.
function passiveCaption(path, children, viewport, covered) {
  for (const n of path) {
    if (n.can.length || inside(viewport, n.box) || !inside(n.box, viewport) ||
        covered.some(box => overlaps(n.box, box)) || children.get(n.node)?.length > 1) break;
    const words = caption(n);
    if (words.length) return [...new Set(words)];
  }
  return null;
}

// Collapse transparent wrappers and merge contained, separate leaves.
// A failed merge is a boundary, not permission to search across the gap.
function merge(n, parts) {
  if (parts.some(p => !p || !inside(p.box, n.box))) return null;
  const named = !!caption(n).length;
  if (!named && !n.can.length && !n.state.length && parts.length === 1) return parts[0];
  const rows = named ? [n] : [];
  for (const [i, part] of parts.entries()) {
    if (parts.some((p, j) => j < i && overlaps(p.box, part.box))) return null;
    // Recover a clickable owner's passive captions around separate nested
    // controls. A passive group with competing controls has no unique owner.
    if (part.boundary) {
      if (!n.can.length) return null;
    } else rows.push(...part.rows);
  }
  // In a row of independent controls a peer can lack action flags.
  // Only the enclosing owner's own caption remains attributable.
  if (parts.some(p => p.boundary)) return { box:n.box, rows:named ? [n] : [] };
  return { box: n.box, rows };
}

// A label-free tile can be a single-child layout. Repeated sibling
// footprints are structural evidence against merging it into another tile.
function repeatedTile(n, peers) {
  const a = n.box;
  return peers?.some(({ role, box: b }) => role === n.role && !overlaps(a, b) &&
    ((a[0] === b[0] && a[2] === b[2]) || (a[1] === b[1] && a[3] === b[3])));
}

// The caller has already validated this exact touch path against all masks.
export function semanticRegion(surface, association, hit, target, viewport, covered) {
  const { map, children } = surface;
  if (!target) return passiveCaption(hit, children, viewport, covered);
  const ref = association.status === 'candidate' ? association.target : association.region;
  if (association.reason === 'unnamed_region') {
    const text = passiveCaption(hit.slice(0, hit.indexOf(target)), children, viewport, covered);
    if (text) return text;
  }
  const path = new Set();
  // Stop at the first component beyond transparent wrappers. A larger
  // matching ancestor cannot compete with the child, but a peer can.
  const rivals = new Set(association.candidates);
  let root, closed = false;
  for (let n = target; n; n = map.get(n.parent)) {
    rivals.delete(n.node);
    closed ||= n.can.includes('swipe') || n.can.includes('edit') || inside(viewport, n.box);
    if (closed) continue;
    path.add(n.node);
    root = n;
    closed = (n !== target && (n.can.length || n.state.length || caption(n).length ||
      children.get(n.node).length > 1)) ||
      repeatedTile(n, children.get(n.parent));
  }
  if (!root || rivals.size) return null;

  // Post-order only the relevant subtree. A detached parent, keyboard,
  // peer control or covered caption must not contribute unseen text.
  const pending = [root], groups = new Map();
  for (const n of pending) {
    if (!path.has(n.node) && (n.can.length || n.state.length)) {
      groups.set(n.node, { box: n.box, boundary: true });
      continue;
    }
    for (const child of children.get(n.node) ?? []) pending.push(child);
  }
  const exclude = new Set([ref.label, ref.placeholder, ...(ref.terms ?? [])]);
  for (const n of pending.reverse()) {
    if (groups.has(n.node)) continue;
    const parts = (children.get(n.node) ?? []).map(child => groups.get(child.node));
    const blocked = covered.some(box => overlaps(n.box, box)) || !inside(n.box, viewport);
    const region = blocked ? null : merge(n, parts);
    groups.set(n.node, region);
    if (!path.has(n.node)) continue;
    if (!region) return null;
    const words = new Set();
    for (const row of region.rows.toSorted(spatial)) {
      for (const text of caption(row)) if (!exclude.has(text)) words.add(text);
    }
    if (words.size) return [...words];
  }
  return null;
}
