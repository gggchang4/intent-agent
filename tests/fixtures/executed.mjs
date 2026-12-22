// Supply the screen BEFORE a real tap, separately from the candidate list after it.
// This is an observation fixture, not a model response or an assertion about the user's goal.
export function observedTap(before, after, operation, type, recipient, object_ref) {
  const app_id = before.context.foreground_app_id;
  before.current_view = {
    app: app_id, app_id, app_build: after.current_view.app_build, window: 'source', id: 'old',
    page: '工具', entities: { item: { type, object_ref } },
    targets: { k: { operation, label: '执行', actions: ['tap'], entity_ref: 'item', recipient_type: recipient } }
  };
  after.kind = 'user_action';
  after.action = { type: 'tap', app_id, window: 'source', view: 'old', target_id: 'k', label: '执行', match: 'event_source' };
}

export function withObservation(frame, operation, type, key) {
  const before = structuredClone(frame);
  before.seq--;
  before.event_at = before.available_at = new Date(Date.parse(frame.event_at) - 100).toISOString();
  before.action = null;
  before.kind = 'state_change';
  frame.current_view.entities[key].object_ref = 'seen';
  observedTap(before, frame, operation, type, null, 'seen');
  return [before, frame];
}
