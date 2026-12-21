// 每一天代表一个独立的合成会话。查询词、控件引用和页面版本随会话变化。
export const at = (day, sec = 0) => new Date(Date.UTC(2026, 11, day, 8, 0, sec)).toISOString();
export function observation(day, chosen = '播放多', app = 'video') {
  const map = app === 'map',
    target_id = 'k' + day,
    name = '查询词' + day;
  const node = (label, operation) => ({ label, operation, actions: ['tap'], entity_ref: 'item' });
  const v = {
    app_id: app,
    app,
    app_build: 'v1',
    window: 'main',
    id: 'view' + day,
    page: map ? '路线方案' : '搜索列表',
    entities: { item: { name, type: map ? '目的地' : '搜索词' } },
    targets: {
      [target_id]: map ? node('公共交通', 'route_option') : node('播放多', 'filter'),
      second: map ? node('驾车', 'route_option') : node('新发布', 'filter')
    }
  };
  const frame = {
    schema_version: 1,
    session: 'session' + day,
    seq: 1,
    revision: 0,
    kind: 'user_action',
    event_at: at(day),
    available_at: at(day),
    current_view: v,
    system_actions: ['back'],
    action: {
      type: 'tap',
      label: map ? '路线' : '搜索',
      region: name,
      app_id: app,
      window: v.window,
      view: 'prev'
    },
    context: { foreground_app_id: app, user_ref: 'local_user', time_slot: 'day' }
  };
  const actual = {
    type: 'tap',
    target_id: v.targets[target_id].label === chosen ? target_id : 'second',
    app_id: app,
    window: v.window,
    view: v.id,
    label: chosen,
    region: name
  };
  const meta = { verified: true, verified_at: at(day, 2), receipt_id: 'receipt' + day };
  return { frame, v, actual, meta };
}
