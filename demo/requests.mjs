import { activeAction, foreground, requestedVerb } from './capabilities.mjs';
import { objectTypes } from './vocabulary.mjs';

const clean = value => (typeof value === 'string' ? value.replace(/\s+/g, '') : '');
const name = entity => clean(entity.name) + clean(entity.branch);

// Associate an observed action with a current entity only when the reference is unique.
// Window-local control IDs from the previous screen cannot establish this link.
export function observedEntity(frame, view) {
  const a = activeAction(frame);
  if (!view || !a || a.window !== view.window) return null;
  const region = clean(a.region).replaceAll('·', '');
  const matches = Object.entries(view.entities).filter(([, e]) => {
    if (a.name_ref && e.name_ref !== a.name_ref) return false;
    if (a.object_ref) return a.object_ref === e.object_ref;
    return region && region === name(e);
  });
  return matches.length === 1 ? matches[0][0] : null;
}

// An explicit request can follow an object across two applications. A bare copy
// has the same provenance, but provides no evidence about the intended operation.
export function linkedObject(ctx, path) {
  const { v, last, sources, entityRef } = ctx;
  const opened = activeAction(last);
  if (entityRef === null || !v || opened?.type !== 'tap' || path.length < 2) return null;
  const entity = v.entities[entityRef];
  const source = path.at(-2).frames.at(-1);
  const copy = activeAction(source);
  const steps = path.at(-1).frames.filter(f => f.action);
  const search = steps[0];
  const query = search && activeAction(search);
  if (
    steps.length !== 2 ||
    steps[1] !== last ||
    !sources.has(source.seq) ||
    copy?.type !== 'copy' ||
    !clean(copy.conversation_ref) ||
    query?.type !== 'submit' ||
    ![copy, query, opened].every(a => a.match === 'event_source') ||
    !(
      Date.parse(source.event_at) < Date.parse(search.event_at) &&
      Date.parse(search.event_at) < Date.parse(last.event_at)
    ) ||
    !clean(entity.name) ||
    clean(query.region) !== clean(entity.name)
  )
    return null;
  const ref = ['object_ref', 'name_ref'].find(k => clean(entity[k]) && entity[k] === copy[k] && entity[k] === query[k]);
  if (
    !ref ||
    [copy, query, opened].some(a =>
      ['object_ref', 'name_ref'].some(k => a[k] != null && entity[k] != null && a[k] !== entity[k])
    )
  )
    return null;
  return { source, search, entity, copy, ref: entityRef };
}

// Conservative language adapter for explicit instructions. Unknown wording,
// negation, multiple goals and ambiguous controls go through normal inference.
const requests = [
  ['share', /(?:发|分享|转).{0,6}(?:回|本|原|这个)群/],
  ['navigate', /查.{0,4}(?:路线|怎么走|怎么去)|规划.{0,3}路线|导航到|怎么走/],
  ['call', /打(?:个)?电话|致电|拨打.{0,5}电话/]
];
export function explicitRequest(ctx, link) {
  if (!link || ctx.last.context.explicit_action) return null;
  const { source, search, entity, copy, ref } = link;
  const text = clean(copy.region).replaceAll('·', '');
  const subject = name(entity);
  if (!subject || !text.includes(subject) || text.length > 120 || !/请|麻烦|帮|我要|我想/.test(text)) return null;
  const instruction = text.replaceAll(subject, '');
  if (/[不没别否或？?]|取消|放弃|已经|改为|改成|然后|再去|先.{1,20}再/.test(instruction.replaceAll('有没有', '')))
    return null;
  const matches = requests.filter(([, pattern]) => pattern.test(instruction));
  if (matches.length !== 1) return null;
  const action = matches[0][0];
  const share = action === 'share';
  if (share && source.current_view?.app_id !== foreground(source)) return null;
  const controls = ctx.options.filter(c => c.entity_ref === ref && c.type === 'tap');
  const targets = controls.filter(c => requestedVerb(c) === action);
  if (targets.length !== 1) return null;
  const key = targets[0].key;
  const branch = ctx.branches.find(
    b => b.via === key && (share ? b.transition === 'resume' && b.seq === source.seq : b.transition === 'new')
  );
  if ((share || action === 'navigate') && !branch) return null;
  const kind =
    action === 'call'
      ? 'store'
      : action === 'navigate' || /位置|地址|定位/.test(instruction)
        ? 'location'
        : objectTypes.has(entity.type)
          ? entity.type
          : 'other';
  const location = kind === 'location' || kind === 'store';
  const evidence = [source.seq, search.seq, ctx.last.seq];
  return {
    task: location ? 'place_lookup' : 'other',
    stage: 'details',
    start: search.seq,
    entity: ref,
    intents: [
      {
        action,
        object_type: kind,
        entity: ref,
        target: share ? 'source' : null,
        evidence,
        support: 'supported',
        actions: [key]
      }
    ],
    task_support: 'inferred',
    actions: [key],
    branch: branch?.key,
    evidence,
    summary: '用户明确请求了与当前对象关联的操作。'
  };
}

// Interpret old, externally supplied context summaries only on matching evidence.
// These are not the hashed records learned by the local behavior ranker.
export function matchesContext(row, ctx, link) {
  if (!link || row.scope !== 'group_place_details') return false;
  if (['app_id', 'app_build', 'page'].some(k => row[k] != null && row[k] !== ctx.v[k])) return false;
  const controls = ctx.options.filter(c => c.entity_ref === link.ref && c.type === 'tap');
  return (
    controls.some(c => requestedVerb(c) === 'navigate') &&
    (row.source === 'personal_L2' ||
      controls.some(c => (row.operation ? c.operation === row.operation : requestedVerb(c) === 'share')))
  );
}

// Incomplete typing and a visible search box can predict a step, not a final goal.
export function localProposal({ prefix, v, last, options }) {
  const controls = options.filter(c => c.target_id !== null);
  if (
    !prefix.some(f => f.action) &&
    !v?.page &&
    !Object.keys(v?.entities ?? {}).length &&
    !controls.length &&
    Array.isArray(last.context.ongoing) &&
    !last.context.ongoing.length
  )
    return { task: null, intent: null, actions: [], summary: '缺少可判断的交互。' };
  const a = activeAction(last);
  if (
    !v ||
    a?.type !== 'edit' ||
    a.window !== v.window ||
    !clean(a.region) ||
    last.context.explicit_action ||
    prefix.some(f => foreground(f) !== v.app_id) ||
    controls.some(c => c.type !== 'tap' || !['search', 'suggestion'].includes(c.operation))
  )
    return null;
  const submits = controls.filter(c => c.operation === 'search');
  if (submits.length !== 1 || v.entities[submits[0].entity_ref]?.name !== a.region) return null;
  const same = controls.filter(c => c.operation === 'suggestion' && v.entities[c.entity_ref]?.name === a.region);
  return {
    task: null,
    intent: null,
    evidence: [last.seq],
    entity: submits[0].entity_ref,
    actions: [submits[0].key, ...(same.length === 1 ? [same[0].key] : [])],
    summary: '已输入查询内容，可能继续提交检索。'
  };
}

// Never let a routine override an explicit instruction or teach a negated preference.
export function constrained(prefix) {
  return prefix.some(
    f =>
      f.context.explicit_action ||
      f.action?.type === 'copy' ||
      f.action?.conversation_ref ||
      /请|帮我|需要|务必|不要|不想|不按|别按|排除/.test(f.action?.region ?? '')
  );
}
