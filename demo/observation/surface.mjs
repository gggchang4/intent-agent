// V11 frame-local evidence. Neither node numbers nor text create trusted object or task IDs.
import { suppressText } from './public.mjs';
import { isApp } from '../app-visits.mjs';

const number = Number.isFinite;
const id = (n) => Number.isSafeInteger(n) && n >= 0;
const string = (s) => typeof s === 'string';
const named = (s) => string(s) && !!s.trim();
const tuple = (x, n) => Array.isArray(x) && x.length === n && x.every(number);
const rect = (b) => tuple(b, 4) && b[0] < b[2] && b[1] < b[3];
const has = ([x, y], b) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3];
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
const flags = { T: 'tap', L: 'long_press', S: 'swipe', E: 'edit' };
const states = { F: 'focused', A: 'selected', C: 'checked', U: 'unchecked', D: 'disabled', E: 'editable' };
const optional = (x) => x === null || string(x);
const locator = ['seq', 'revision', 'view', 'window', 'app_id'];
const kinds = ['single_tree', 'window', 'no_window', 'shifted'];
const changes = [null, undefined, 'same', 'changed'];
const keys = new Set([
  ...locator,
  'version',
  'kind',
  'size',
  'title',
  'clock',
  'modal',
  'ime',
  'keys',
  'overlay',
  'nodes',
  'before',
  'image_bytes',
  'tree_bytes',
  'wait',
  'point',
  'direction'
]);
const only = (o, allowed) =>
  !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => allowed.has(k));

function check(ok) {
  if (!ok) throw new Error('Invalid V11 structured observation');
}

function decodeNode(row, size) {
  // Transport tuple keeps the native 64,000 byte route usable without shipping a raw tree or image.
  check(Array.isArray(row) && row.length >= 5 && row.length <= 10 && row.slice(5).every(optional));
  const [node, parent, box, role, bits, text, description, hint, resource, tooltip] = row;
  check(
    id(node) &&
      (parent === null || (id(parent) && parent !== node)) &&
      rect(box) &&
      string(role) &&
      string(bits) &&
      /^[TLSEFACUD]*$/.test(bits) &&
      !(bits.includes('C') && bits.includes('U')) &&
      box[0] < size[0] &&
      box[1] < size[1] &&
      box[2] > 0 &&
      box[3] > 0
  );
  const select = (book) =>
    Object.keys(book)
      .filter((k) => bits.includes(k))
      .map((k) => book[k]);
  const can = bits.includes('D') ? [] : select(flags),
    state = select(states);
  const fields = Object.fromEntries(
    Object.entries({ text, description, hint, tooltip, resource }).filter(([, s]) => named(s))
  );
  const words = [...new Set([text, description, hint, tooltip].filter(named))];
  return { node, parent, box, role, fields, words, can, state };
}

export function readSurface(frame) {
  const ui = frame.ui,
    view = frame.current_view;
  check(
    only(ui, keys) &&
      ui.version === 1 &&
      id(ui.seq) &&
      id(ui.revision) &&
      named(ui.view) &&
      named(ui.window) &&
      ui.seq === frame.seq &&
      ui.revision === frame.revision &&
      ui.window === view?.window &&
      ui.view === view?.id &&
      ui.app_id === view?.app_id &&
      ui.app_id === frame.context.foreground_app_id &&
      optional(ui.app_id) &&
      optional(ui.title) &&
      kinds.includes(ui.kind) &&
      tuple(ui.size, 2) &&
      ui.size.every((n) => n > 0) &&
      ['ordinal', 'image', 'device'].includes(ui.clock) &&
      (ui.modal === null || typeof ui.modal === 'boolean') &&
      (ui.ime === null || (Array.isArray(ui.ime) && ui.ime.every(rect))) &&
      Array.isArray(ui.overlay) &&
      ui.overlay.every(rect) &&
      Array.isArray(ui.keys) &&
      Array.isArray(ui.nodes) &&
      changes.includes(ui.image_bytes) &&
      changes.includes(ui.tree_bytes)
  );
  if (ui.kind === 'shifted' || ui.kind === 'no_window') check(!ui.nodes.length && !ui.keys.length);
  if (ui.kind === 'single_tree') check(ui.ime === null && ui.modal === null);
  if (ui.wait !== undefined) check(ui.wait === true && !frame.action);
  if (ui.before !== undefined) {
    const b = ui.before;
    check(
      only(b, new Set(locator)) &&
        id(b.seq) &&
        id(b.revision) &&
        named(b.view) &&
        named(b.window) &&
        optional(b.app_id) &&
        b.seq < ui.seq
    );
  }
  if (ui.point !== undefined)
    check(tuple(ui.point, 2) && ['tap', 'long_press', 'swipe'].includes(frame.action?.type));
  if (ui.direction !== undefined)
    check(
      frame.action?.type === 'swipe' && ['up', 'down', 'left', 'right', 'unknown'].includes(ui.direction)
    );
  const map = new Map(),
    children = new Map();
  for (const row of ui.nodes) {
    const obj = decodeNode(row, ui.size);
    check(!map.has(obj.node));
    map.set(obj.node, obj);
    if (obj.parent !== null) {
      if (!children.has(obj.parent)) children.set(obj.parent, []);
      children.get(obj.parent).push(obj);
    }
  }
  // A filtered parent may be absent. Follow only links whose endpoints survived visibility checks.
  const done = new Set();
  for (const start of map.values()) {
    const visited = new Set();
    for (let n = start; n && !done.has(n.node); n = map.get(n.parent)) {
      check(!visited.has(n.node));
      visited.add(n.node);
    }
    for (const n of visited) done.add(n);
  }
  const keyIds = new Set();
  const keyboard = ui.keys.map((row) => {
    check(
      Array.isArray(row) &&
        row.length === 3 &&
        id(row[0]) &&
        !map.has(row[0]) &&
        !keyIds.has(row[0]) &&
        rect(row[1]) &&
        named(row[2]) &&
        ui.ime?.length
    );
    keyIds.add(row[0]);
    return { node: row[0], box: row[1], label: row[2] };
  });
  const nodes = [...map.values()];
  const records = nodes.filter((n) => n.words.length || n.can.length || n.state.length || n.fields.resource);
  // Keep the raw parent. A layout-only container can be omitted without losing
  // the path to a visible row. Never walk past a missing (filtered) parent.
  const retained = new Set(records.map(n => n.node)), nearest = new Map();
  for (const n of records) {
    let id = n.parent;
    if (retained.has(id)) continue;
    const skipped = [];
    while (map.has(id) && !retained.has(id) && !nearest.has(id)) {
      skipped.push(id);
      id = map.get(id).parent;
    }
    const ancestor = retained.has(id) ? id : nearest.get(id) ?? null;
    for (const k of skipped) nearest.set(k, ancestor);
    if (ancestor != null) n.ancestor = ancestor;
  }
  const terms = new Set(records.flatMap((n) => n.words));
  return { frame, ui, map, children, keyboard, nodes, records, terms };
}

export function continuous(before, after) {
  if (!before || !after.ui.before) return false;
  const a = before.frame,
    b = after.frame;
  return (
    a.session === b.session &&
    a.seq + 1 === b.seq &&
    a.context.user_ref === b.context.user_ref &&
    locator.every((k) => after.ui.before[k] === before.ui[k]) &&
    Date.parse(a.available_at) <= Date.parse(b.event_at) &&
    (!b.action || b.action.app_id === a.ui.app_id)
  );
}

// This can only veto a binding. All original receipt checks remain in previousControl.
export function allowsDeviceControl(previous, frame) {
  if (!previous?.ui && !frame.ui) return true;
  const prior = previous?.ui,
    next = frame.ui;
  if (
    prior?.clock !== 'device' ||
    next?.clock !== 'device' ||
    !isApp(prior.app_id) ||
    ['shifted', 'no_window'].includes(prior.kind) ||
    !continuous({ frame: previous, ui: prior }, { frame, ui: next })
  )
    return false;
  const point = next.point;
  return (
    !point ||
    (has(point, [0, 0, ...prior.size]) &&
      !prior.overlay.some((b) => has(point, b)) &&
      !prior.ime?.some((b) => has(point, b)))
  );
}

// A caption may come from non-clickable descendants of the hit container, never a nested button.
function descendantWords(screen, item) {
  const pending = [...(screen.children.get(item.node) ?? [])],
    words = new Set();
  while (pending.length) {
    const child = pending.pop();
    if (child.can.length) continue;
    for (const w of child.words) words.add(w);
    pending.push(...(screen.children.get(child.node) ?? []));
  }
  return [...words];
}
function describe(screen, item) {
  const owned = item.words.length ? item.words : descendantWords(screen, item);
  const ref = { node: item.node, box: item.box, role: item.role, parent: item.parent,
    ...(item.ancestor != null && { ancestor: item.ancestor }) };
  if (item.fields.resource && owned.length === 1 && /^(desc|description)$/i.test(owned[0].trim()))
    return { ...ref, label: item.fields.resource, source: 'resource', placeholder: owned[0] };
  if (item.words.length || owned.length === 1)
    return {
      ...ref,
      label: owned.join(' / '),
      source: item.words.length ? 'node' : 'descendant',
      ...(owned.length > 1 && { terms: owned })
    };
  if (item.fields.resource) return { ...ref, label: item.fields.resource, source: 'resource' };
  return { ...ref, source: 'container' };
}

function vicinity(screen, item) {
  const children = screen.children.get(item.node) ?? [];
  const peers = item.parent === null ? [] : (screen.children.get(item.parent) ?? []);
  const sameLine = peers.filter((p) => p !== item && p.box[1] < item.box[3] && p.box[3] > item.box[1]);
  // Preserve ownership and competing controls. A spatial neighbor is not an identity assertion.
  const pick = (items, relation) =>
    items
      .filter((n) => n.words.length || n.can.length)
      .map((n) => ({
        node: n.node,
        relation,
        ...(n.words.length && { label: n.words.join(' / ') }),
        ...(n.can.length && { can: n.can })
      }));
  return [...pick(children, 'child'), ...pick(sameLine, 'same_row')];
}

function geometry(screen, point, kind) {
  const { ui } = screen;
  const unavailable = (reason) => ({ status: 'unknown', source: 'geometry', reason });
  if (ui.kind === 'shifted' || ui.kind === 'no_window') return unavailable(ui.kind);
  if (!point) return unavailable('point_absent');
  if (!has(point, [0, 0, ...ui.size])) return unavailable('outside_screen');
  if (ui.overlay.some((b) => has(point, b))) return unavailable('system_overlay');
  if (ui.ime?.some((b) => has(point, b))) {
    const candidates = screen.keyboard
      .filter((n) => has(point, n.box))
      .sort((a, b) => area(a.box) - area(b.box));
    const first = candidates[0];
    if (!first || kind !== 'tap') return unavailable('keyboard_region');
    const base = { source: 'keyboard', candidates: candidates.map((c) => c.node) };
    if (candidates.length > 1 && area(first.box) === area(candidates[1].box))
      return { ...base, status: 'conflict', reason: 'overlapping_keys' };
    return { ...base, status: 'candidate', target: first };
  }
  const hits = screen.records
    .filter((n) => n.can.includes(kind) && has(point, n.box))
    .sort((a, b) => area(a.box) - area(b.box));
  if (!hits.length) return unavailable('no_control');
  const candidates = hits.map((v) => v.node);
  const base = { source: 'geometry', candidates };
  const smallest = hits.filter((n) => area(n.box) === area(hits[0].box));
  const readable = smallest.length === 1 ? smallest : smallest.filter((n) => ['node', 'descendant'].includes(describe(screen, n).source));
  if (
    smallest.length > 1 &&
    (readable.length !== 1 || smallest.some((n) => n.box.some((x, i) => x !== hits[0].box[i])))
  )
    return {
      ...base,
      status: 'conflict',
      reason: 'competing_targets',
      alternatives: smallest.map((n) => describe(screen, n))
    };
  const hit = readable[0] ?? hits[0];
  if (area(hit.box) > 0.65 * ui.size[0] * ui.size[1])
    return { ...base, status: 'unknown', reason: 'large_container' };
  const target = describe(screen, hit);
  const related = vicinity(screen, hit);
  if (!target.label) return { ...base, status: 'unknown', reason: 'unnamed_region', region: target, related };
  // Two independently clickable sibling labels can overlap. Area cannot establish their z-order.
  const rivals = hits.filter((n) => n !== hit && n.parent === hit.parent && n.words.length);
  if (rivals.length)
    return {
      ...base,
      status: 'conflict',
      reason: 'competing_targets',
      alternatives: [target, ...rivals.map((n) => describe(screen, n))]
    };
  return { ...base, status: 'candidate', target, ...(related.length && { related }) };
}

function track(association, before, after) {
  const { target } = association;
  if (!target || association.source === 'keyboard' || target.source === 'resource') return;
  const unknown = (reason) => ({ status: 'unknown', reason });
  if (['shifted', 'no_window'].includes(after.ui.kind)) return unknown('unusable_after');
  if (before.ui.app_id !== after.ui.app_id) return unknown('foreground_evidence_changed');
  // Joined display labels need to be compared as individual fields on a single node.
  const terms = target.terms ?? [target.label];
  const hasAll = (n) => terms.every((w) => n.words.includes(w));
  const matches = after.records.filter(hasAll).map((n) => n.node);
  // This links a previous label to observations, never an object_ref. Both ends are local to this event.
  if (!matches.length) return unknown('label_not_repeated');
  const prior = before.records.filter(hasAll);
  if (matches.length > 1 || prior.length > 1)
    return { status: 'conflict', reason: 'repeated_label', nodes: matches };
  return { status: 'candidate', reason: 'same_text_only', nodes: matches };
}

function focusedField(before) {
  if (!before) return { status: 'unknown', reason: 'predecessor_unavailable' };
  if (['shifted', 'no_window'].includes(before.ui.kind)) return { status: 'unknown', reason: before.ui.kind };
  const fields = before.records.filter((n) => n.can.includes('edit') && n.state.includes('focused'));
  if (!fields.length) return { status: 'unknown', reason: 'no_focused_field' };
  if (fields.length > 1)
    return { status: 'conflict', reason: 'multiple_focus', nodes: fields.map((n) => n.node) };
  const n = fields[0];
  return {
    status: 'candidate',
    source: 'focused_editable',
    node: n.node,
    parent: n.parent,
    box: n.box,
    ...n.fields
  };
}

export function executed(before, after, fact) {
  const a = after.frame.action,
    { point, direction, wait } = after.ui;
  const kind = a?.type ?? (wait ? 'wait' : 'state_change');
  const action = { kind };
  if (point) action.point = point;
  if (direction) action.direction = direction;
  const visible = a && !suppressText(after.frame, before?.ui.app_id);
  if (visible && kind === 'edit' && string(a.region)) {
    action.input = a.region;
    action.field_before = focusedField(before);
    const fields = after.records.filter((n) => n.state.includes('editable'));
    action.field_matches = fields.filter((n) => n.fields.text === a.region).map((n) => n.node);
  } else if (visible && kind === 'switch_app' && named(a.region)) action.requested_app = a.region;
  else if (visible && (a.type === 'instruction' || a.type === 'copy' || a.conversation_ref) && named(a.region))
    action.source_text = a.region;
  if (kind === 'tap' || kind === 'long_press') {
    if (!before) action.association = { status: 'unknown', reason: 'predecessor_unavailable' };
    else if (
      fact.hit &&
      isApp(before.ui.app_id) &&
      before.ui.clock === 'device' &&
      after.ui.clock === 'device'
    ) {
      const { control } = fact.hit;
      action.association = {
        status: 'verified',
        source: a.match,
        label: control.label,
        ...(control.operation && { operation: control.operation })
      };
    } else {
      action.association = geometry(before, point, kind);
      const next = track(action.association, before, after);
      if (next) action.after_link = next;
    }
  }
  if (kind === 'swipe' && point) action.path = 'single_point';
  return action;
}
