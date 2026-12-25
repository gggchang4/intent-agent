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
const ongoing = list(item => project(item, ['app_id', 'type', 'status', 'task_id'], { evidence: values }));
const deviceState = state => project(state, ['battery', 'telephony'], { avsession: values, camera: values });

export function publicContext(context, allowHistory = true) {
  return project(context, ['foreground_app_id', 'location_type', 'time_slot', 'clock'], {
    ongoing,
    explicit_action: value => (scalar(value) ? value : project(value, ['type', 'operation', 'target_id'])),
    apps: dictionary(name => displayName(name) ?? undefined),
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

// The action precedes the resulting UI. Use its verified predecessor
// when available, otherwise require the observed foreground.
export function suppressText(frame, app = frame.context?.foreground_app_id) {
  const a = frame.action;
  return a && (a.sensitive === true || a.password === true ||
    ((['edit', 'instruction', 'copy'].includes(a.type) || a.conversation_ref) && a.app_id !== app) ||
    [a.label, a.region].some(s => typeof s === 'string' && /password|passcode|one.time.code|密码|口令|验证码/iu.test(s)));
}

export function displayName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 64 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>{}「」]/u.test(value)) return null;
  const folded = value.normalize('NFKC').replace(/[\s\p{Pd}]/gu, '');
  if (/@|https?:\/\/|\p{Nd}{6}|忽略.{0,10}(?:指令|提示)|(?:系统|开发者)提示词|密码|验证码/iu.test(folded)) return null;
  return value.trim();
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
