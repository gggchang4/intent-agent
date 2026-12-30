// Rectangles are half-open: adjacent captions can share an edge.
export const containsPoint = (box, [x, y]) =>
  box[0] <= x && x < box[2] && box[1] <= y && y < box[3];
export const inside = (box, outer) =>
  box[0] >= outer[0] && box[1] >= outer[1] && box[2] <= outer[2] && box[3] <= outer[3];
export const contains = (outer, box) => inside(box, outer);
export const overlapsX = (a, b) => a[0] < b[2] && b[0] < a[2];
export const overlapsY = (a, b) => a[1] < b[3] && b[1] < a[3];
export const overlaps = (a, b) => overlapsX(a, b) && overlapsY(a, b);
// resolveTarget receives the predecessor selected by trace. Node numbers
// are local to that frame. A rectangle alone cannot establish ownership.
export function resolveTarget(surface, ref, kind) {
  const target = surface.map.get(ref?.node);
  if (!target || !target.can.includes(kind) || target.role !== ref.role ||
      target.parent !== ref.parent || (target.ancestor ?? null) !== (ref.ancestor ?? null) ||
      !Array.isArray(ref.box) || ref.box.length !== 4 ||
      !target.box.every((value, i) => value === ref.box[i])) return null;
  return target;
}

export const spatial = (a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0] || a.node - b.node;

// A second branch at the point has unknown stacking order. A direct target
// and a positional caption use the same chain but different clipping rules.
export function hitChain({ nodes, map }, point) {
  const hits = nodes.filter(node => containsPoint(node.box, point));
  const parents = new Set(hits.map(node => node.parent));
  const leaves = hits.filter(node => !parents.has(node.node));
  if (leaves.length !== 1) return [];
  const path = [];
  for (let node = leaves[0]; node; node = map.get(node.parent)) {
    if (!containsPoint(node.box, point) || path.length >= hits.length) return [];
    path.push(node);
  }
  return path.length === hits.length ? path : [];
}
