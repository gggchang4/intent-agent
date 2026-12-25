// Synthetic observations only. The external replay reads the archived .C frames instead.
export function screen(previous = null, options = {}) {
  const { app = 'shop', words = 'Panel', action, seq = (previous?.seq ?? 0) + 1, tag,
    user = 'owner', session = 'stream', entities = {}, targets = {}, kind = 'window' } = options;
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();
  const frame = {
    session, schema_version: 1, seq, revision: 1, event_at: at, available_at: at,
    context: { user_ref: user, foreground_app_id: app, ...(tag && { task_ref: tag }) },
    kind: action ? 'user_action' : 'state_change',
    action: action ? { app_id: previous ? previous.context.foreground_app_id : app, ...action } : null,
    system_actions: [],
    current_view: { app_id: app, app, app_build: 'build', window: 'main', id: 'v' + seq,
      page: null, entities, targets }
  };
  const locator = f => ({ seq: f.seq, revision: f.revision, app_id: f.current_view.app_id,
    view: f.current_view.id, window: f.current_view.window });
  frame.ui = {
    version: 1, ...locator(frame), title: null, clock: 'ordinal', size: [100, 200],
    kind, modal: false, ime: [], overlay: [], keys: [],
    nodes: ['no_window', 'shifted'].includes(kind) ? [] : [
      [3, null, [10, 10, 90, 40], 'Button', 'T'],
      [4, 3, [10, 10, 90, 40], 'Layout', ''],
      [5, 4, [10, 10, 90, 40], 'Text', '', words]
    ],
    ...(previous && { before: locator(previous) }),
    ...(action?.type === 'tap' && { point: [20, 22], tree_bytes: words === 'Panel' ? 'same' : 'changed',
      image_bytes: 'changed' })
  };
  return frame;
}

export const goal = (action, evidence, other) =>
  ({ action, object_type: 'product', evidence, support: 'inferred', ...other });
export const proposal = (evidence, intents = [], other) =>
  ({ task: 'product_browse', stage: 'details', task_support: 'inferred', evidence, intents, actions: [], ...other });
export const respond = proposal => async () => ({ model: 'offline-fixture', proposal });
export const fail = async () => { throw new TypeError('offline'); };
