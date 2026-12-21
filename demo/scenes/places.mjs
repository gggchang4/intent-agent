import { activeView } from '../snapshot.mjs';
import { foreground, activeAction as action } from './controls.mjs';

const text = value => typeof value === 'string' && !!value.trim();
const clean = value => (text(value) ? value.replace(/\s+/g, '') : '');

// 回放中的示例页面规则。输入为端侧对齐后的控件与区域，原始无障碍树不出端。
export function placeEvent(input, objects) {
  const a = input.action;
  const v = activeView(input);
  if (input.kind !== 'user_action' || a?.type !== 'tap') return null;
  const event = { seq: input.seq, app_id: a.app_id, kind: 'tap', fact: a.label ? '点击' + a.label : '发生点击' };
  if (
    !v ||
    a.app_id !== v.app_id ||
    v.app_id !== 'app_map' ||
    v.app_build !== 'demo-1' ||
    a.label !== '详情' ||
    v.page !== '门店详情'
  )
    return event;
  const entities = Object.entries(v.entities).filter(
    ([ref, obj]) =>
      objects[ref] && obj.type === '餐厅门店' && obj.name && obj.branch && a.region === obj.name + '·' + obj.branch
  );
  if (entities.length !== 1) return event;
  const [ref, obj] = entities[0];
  const taps = Object.values(v.targets).filter(t => t.entity_ref === ref && t.actions.includes('tap'));
  const complete = ['分享', '路线', '电话'].every(label => taps.some(t => t.label === label));
  if (!complete) return event;
  return {
    ...event,
    kind: 'place_details_opened',
    object_id: objects[ref],
    fact: '点击' + obj.branch + '的详情按钮，页面显示分享、路线和电话入口'
  };
}

// 本例的端侧检索条件。关联标识只在本次会话内比较，无需保存剪贴板原文。
export function lookupPlaceMemory(input, prefix, index) {
  const v = activeView(input);
  const { copied, searched, entity_ref } = prefix;
  const opened = v?.entities[entity_ref];
  const fromGroup =
    prefix.session === input.session &&
    copied?.kind === 'place_name_copied' &&
    copied.app_id === 'app_chat' &&
    searched?.kind === 'place_searched' &&
    !!copied.name_ref &&
    copied.name_ref === searched?.name_ref &&
    searched.name_ref === opened?.name_ref &&
    copied.seq < searched.seq &&
    searched.seq < input.seq &&
    searched.app_id === v?.app_id &&
    v?.page === '门店详情';
  const canShare = Object.values(v?.targets ?? {}).some(
    node => node.operation === 'open_share_panel' && node.actions.includes('tap') && node.entity_ref === entity_ref
  );
  const records = index.records
    .filter(r => {
      if (r.source === 'ui_transition') {
        return (
          v &&
          r.app_id === v.app_id &&
          r.app_build === v.app_build &&
          r.page === v.page &&
          Object.values(v.targets).some(t => t.operation === r.operation && t.actions.includes('tap'))
        );
      }
      if (!fromGroup || r.scope !== 'group_place_details') return false;
      if (r.source === 'personal_L2') return true;
      return r.source === 'personal_L3' && canShare;
    })
    .map(({ scope, ...record }) => record);
  return { session: input.session, seq: input.seq, revision: input.revision, version: index.version, records };
}

// A copied place name alone carries no goal. Restrict local resolution to a
// single affirmative request linked through search to the currently open detail.
const goals = [
  {
    intent: 'share_location',
    operation: 'open_share_panel',
    pattern: /(?:位置|地址|定位).{0,5}(?:发|分享|转).{0,4}群|(?:发|分享|转).{0,4}群.{0,5}(?:位置|地址|定位)/,
    summary: '可能要把该地点的位置分享回原群聊。'
  },
  {
    intent: 'check_route',
    operation: 'view_routes',
    pattern: /查.{0,4}(?:路线|怎么走|怎么去)|规划.{0,3}路线|导航到/,
    summary: '可能要查看去往该地点的路线。'
  },
  {
    intent: 'call_store',
    operation: 'call_store',
    pattern: /打(?:个)?电话|致电|拨打.{0,5}电话/,
    summary: '可能要致电当前门店。'
  }
];

export function requestedPlace(ctx, path) {
  const { v, last, options, payload } = ctx;
  if (
    !v ||
    last.context.explicit_action ||
    action(last)?.type !== 'tap' ||
    action(last).window !== v.window ||
    Object.keys(v.entities).length !== 1
  )
    return null;
  const [ref, entity] = Object.entries(v.entities)[0];
  if (!text(entity.name_ref) || !text(entity.name) || (entity.branch != null && !text(entity.branch))) return null;
  const place = clean(entity.name) + clean(entity.branch);
  if (clean(action(last).region).replaceAll('·', '') !== place) return null;
  if (path.length < 2) return null;
  const source = path.at(-2).frames.at(-1),
    copy = action(source);
  const actions = path.at(-1).frames.filter(f => f.action);
  const search = actions[0],
    query = search && action(search);
  if (
    actions.length !== 2 ||
    copy?.type !== 'copy' ||
    query?.type !== 'submit' ||
    copy.name_ref !== entity.name_ref ||
    query.name_ref !== entity.name_ref ||
    !text(copy.conversation_ref) ||
    clean(query.region) !== clean(entity.name) ||
    ![copy, query, action(last)].every(a => a.match === 'event_source') ||
    !(
      Date.parse(source.event_at) < Date.parse(search.event_at) &&
      Date.parse(search.event_at) < Date.parse(last.event_at)
    )
  )
    return null;
  const request = clean(copy.region);
  if (
    !request.replaceAll('·', '').includes(place) ||
    request.length > 120 ||
    !/(请|麻烦|帮|我要|我想)/.test(request) ||
    /[不没别否或？?]|取消|放弃|已经|改为|改成|然后|再去|先.{1,20}再/.test(request.replaceAll('有没有', ''))
  )
    return null;
  const instruction = request
    .replaceAll(clean(entity.name) + clean(entity.branch), '')
    .replaceAll(clean(entity.name), '');
  const matches = goals.filter(g => g.pattern.test(instruction));
  if (matches.length !== 1) return null;
  const { intent, operation, summary } = matches[0];
  if (
    intent === 'share_location' &&
    (!/(回|本|原|这个)群/.test(request) ||
      source.current_view?.app_id !== foreground(source) ||
      !source.current_view?.page?.includes?.('群'))
  )
    return null;
  const targets = options.filter(o => o.type === 'tap' && o.entity_ref === ref && o.operation === operation);
  if (targets.length !== 1) return null;
  const key = targets[0].key;
  const share = intent === 'share_location';
  const branch = payload.branches.find(
    b => b.via === key && (share ? b.transition === 'resume' && b.seq === source.seq : b.transition === 'new')
  );
  if ((share || intent === 'check_route') && !branch) return null;
  return {
    task: 'place_lookup',
    stage: 'details',
    start: search.seq,
    entity: ref,
    intent,
    actions: [key],
    branch: branch?.key,
    summary,
    why: summary,
    evidence: [source.seq, search.seq, last.seq]
  };
}

// Keep coarse entity types only. A name is never used as a persistent key.
const kinds = [
  ['transport', /车站|机场|码头|客运|交通枢纽|火车站|地铁|高铁|站$/],
  ['education', /校园|大学|学院|中学|小学|学校|教育/],
  ['leisure', /景区|景点|景观|公园|游乐|展馆|博物|动物园|植物园|水族|海洋|美术|剧院|游览|文旅|休闲/],
  ['health', /医院|诊所|药店|医疗|卫生院/],
  ['retail', /购物|商场|超市|商店|便利店/],
  ['food', /餐厅|饭店|餐饮|咖啡|茶馆/]
];
export function focus(view, action) {
  if (!view || !action?.region) return null;
  const entity = Object.values(view.entities).find(e => e.name === action.region);
  if (!entity || entity.type !== '地点') return null;
  for (const source of [entity.category, entity.name]) {
    const kind = typeof source === 'string' && kinds.find(([, re]) => re.test(source))?.[0];
    if (kind) return kind;
  }
  return null;
}
