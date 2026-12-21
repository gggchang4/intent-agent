// Only fields that are part of the inference contract may leave the device.
// Keep the original order of accepted fields for archived request fingerprints.
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);

function project(record, keys, nested = {}) {
  const kept = [];
  for (const [key, value] of Object.entries(record ?? {})) {
    if (Object.hasOwn(nested, key)) {
      const mapped = value == null ? value : nested[key](value);
      if (mapped !== undefined) kept.push([key, mapped]);
    } else if (keys.includes(key) && scalar(value)) {
      kept.push([key, value]);
    }
  }
  return Object.fromEntries(kept);
}

const list = map => value => (Array.isArray(value) ? value.map(map).filter(x => x !== undefined) : undefined);
const values = list(value => (scalar(value) ? value : undefined));
const dictionary = map => record =>
  Object.fromEntries(
    Object.entries(record ?? {})
      .map(([key, value]) => [key, map(value)])
      .filter(([, v]) => v !== undefined)
  );

export const publicEntity = item =>
  project(item, [
    'type',
    'name',
    'text',
    'branch',
    'category',
    'quantity',
    'starts_at',
    'conversation_ref',
    'order_ref',
    'media_ref',
    'object_ref',
    'name_ref'
  ]);
const entities = dictionary(publicEntity);
const targets = dictionary(item => project(item, ['label', 'entity_ref', 'operation'], { actions: values }));
const ongoing = list(item => project(item, ['app_id', 'type', 'status', 'task_id'], { evidence: values }));
const deviceState = state => project(state, ['battery', 'telephony'], { avsession: values, camera: values });

export function publicContext(context, allowHistory = true) {
  return project(context, ['foreground_app_id', 'location_type', 'time_slot', 'clock'], {
    ongoing,
    explicit_action: value => (scalar(value) ? value : project(value, ['type', 'operation', 'target_id'])),
    apps: dictionary(name => (typeof name === 'string' ? name : undefined)),
    touch_windows_last_30s_in_app: dictionary(n => (Number.isInteger(n) ? n : undefined)),
    recent_device_state: deviceState,
    ...(allowHistory &&
      context.personalization !== false && {
        previous_completed_sessions: list(
          list(item => (Array.isArray(item) ? values(item) : typeof item === 'string' ? item : undefined))
        )
      })
  });
}

export function publicView(view) {
  return view ? { app_id: view.app_id, page: view.page, entities: entities(view.entities) } : null;
}

export function publicMemory(row) {
  return project(row, [
    'id',
    'source',
    'scope',
    'context',
    'outcome',
    'matches',
    'opportunities',
    'app_id',
    'app_build',
    'page',
    'operation',
    'foreground_app_id'
  ]);
}

// The optional V1 transport receives frames rather than the new proposal payload.
export function legacyFrame(frame, allowHistory) {
  return project(frame, ['schema_version', 'session', 'seq', 'revision', 'kind', 'event_at', 'available_at'], {
    context: context => publicContext(context, allowHistory),
    action: action =>
      project(action, [
        'app_id',
        'window',
        'view',
        'type',
        'target_id',
        'label',
        'region',
        'match',
        'name_ref',
        'conversation_ref',
        'order_ref',
        'media_ref',
        'object_ref'
      ]),
    current_view: view =>
      project(view, ['app_id', 'app', 'app_build', 'page', 'window', 'id'], {
        entities,
        targets,
        visible_order: values
      }),
    system_actions: values
  });
}
