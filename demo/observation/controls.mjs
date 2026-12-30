import { isControlBehavior } from '../shared/capabilities.mjs';

// Only the active foreground window can supply a concrete control.
export function activeView(input) {
  const v = input.current_view;
  return v?.app_id && v.app_id === input.context.foreground_app_id ? v : null;
}

function control(view, objects, target_id, node, type) {
  return {
    type, target_id, label: node.label,
    ...(type === 'tap' && isControlBehavior(node.behavior) && { behavior: node.behavior }),
    operation: type === 'tap' ? (node.operation ?? null) : null,
    object_id: Object.hasOwn(view.entities, node.entity_ref) && Object.hasOwn(objects, node.entity_ref)
      ? (objects[node.entity_ref] ?? null) : null
  };
}
const systemAction = type => ({ type, target_id: null, label: null, object_id: null, operation: null });

function candidates(input, objects) {
  const view = activeView(input);
  const controls = Object.entries(view?.targets ?? {}).flatMap(([target_id, node]) =>
    [...new Set(node.actions)].map(type => control(view, objects, target_id, node, type))
  );
  return [...controls, ...Array.from(new Set(input.system_actions), systemAction)];
}

// Keep existing keys for unambiguous controls. A control named "back" must
// never shadow a system action, even when "tap@back" is also a real target.
export function actionOptions(frame, view, objects) {
  const system = new Set(frame.system_actions);
  const reserved = new Set([...system, ...Object.keys(view?.targets ?? {})]);
  return candidates(frame, objects).map(candidate => {
    const { type, target_id } = candidate;
    if (target_id === null) return { key: type, ...candidate, entity_ref: null };
    const target = view.targets[target_id];
    let key = target_id;
    if (target.actions.length > 1 || system.has(key)) {
      const base = type + '@' + target_id;
      key = base;
      for (let n = 2; reserved.has(key); n++) key = base + '#' + n;
      reserved.add(key);
    }
    return { key, ...candidate, entity_ref: target.entity_ref };
  });
}

// Re-read the selected control. prepare() may have returned to a caller
// who edited the projected options before calling assemble().
export function resolveControl({ last, objects }, action) {
  const { type, target_id } = action;
  const view = activeView(last);
  const node = typeof target_id === 'string' && Object.hasOwn(view?.targets ?? {}, target_id)
    ? view.targets[target_id] : null;
  return target_id === null
    ? Array.isArray(last.system_actions) && last.system_actions.includes(type) && systemAction(type)
    : view?.entities && Array.isArray(node?.actions) && node.actions.includes(type) &&
      control(view, objects, target_id, node, type);
}
