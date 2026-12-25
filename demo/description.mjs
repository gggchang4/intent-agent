import { displayText, wording } from './display-text.mjs';

// A conflicting reading may invalidate a sentence even if a different
// structured candidate survives. Re-evaluate this on receipt and on reuse.
export function textPermitted(ctx) {
  if (!ctx.requestInput) return true;
  const readings = ctx.directives;
  return !!readings?.length && readings.every(d => d.state === 'affirm' ||
    readings.some(r => r.state === 'affirm' && r.seq > d.seq && r.action === d.action &&
      r.object === d.object && r.target === d.target));
}

const fold = text => text.normalize('NFKC').toLowerCase();
const compact = text => fold(text).replace(/\s+/gu, '');
// Keep decimal amounts, thousands groups and clock values intact.
const numbers = text => (fold(text).match(/(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.:]\d+)*/gu) ?? [])
  .map(n => n.replaceAll(',', ''));

// Only an actual input can substantiate a numerical requirement. Never
// promote a displayed value, copied string or model-supplied quote to one.
function requirements(ctx, row, scene = false) {
  const { trajectory, activity, current } = ctx.state;
  const ref = current?.entities?.[row.entity]?.ref;
  const sources = [];
  const local = ({ event }) => (!activity || activity.evidence.includes(event.seq)) &&
    !(ref && event.acted && ref !== event.acted);
  const edit = trajectory.findLast(t => local(t) && t.event.input != null)?.event;
  if (edit && row.evidence.includes(edit.seq)) sources.push(edit.input);
  const seq = ctx.requestInput
    ? ctx.directives?.findLast(d => d.entity === row.entity && d.state === 'affirm' &&
        (scene || (d.action === row.action && d.target === (row.target ?? null))))?.seq
    : trajectory.findLast(t => local(t) && t.event.kind === 'instruction')?.event.seq;
  if (seq != null && row.evidence.includes(seq)) {
    const e = ctx.state.facts.get(seq)?.event;
    if (e?.kind === 'instruction' && e.source_text) sources.push(e.source_text);
  }
  return sources;
}

// Read only visible text and observed events in cited frames. Do not search
// IDs, auxiliary annotations, omitted pages, other turns or the model reply.
function observedText(ctx, ids) {
  const samples = [];
  for (const seq of new Set(ids)) {
    const step = ctx.state.facts.get(seq)?.observation ?? ctx.state.trajectory.find(t => t.event.seq === seq);
    if (!step) continue;
    const e = step.event;
    samples.push(e.input, e.source_text, e.fact, e.association?.target?.label);
    if (ctx.omitted?.has(seq)) continue;
    const current = seq === ctx.last.seq;
    const view = current ? ctx.state.current : step.after;
    const page = view?.same_summary_as ? ctx.state.facts.get(view.same_summary_as)?.observation?.after : view;
    samples.push(step.page, page?.title, ...(page?.texts ?? []));
    for (const n of page?.items ?? page?.states ?? []) samples.push(n.text, n.description);
    for (const n of page?.repeated ?? []) samples.push(n.text);
    if (!current) continue;
    const apps = ctx.payload.context.apps;
    if (apps && Object.hasOwn(apps, ctx.v?.app_id)) samples.push(apps[ctx.v.app_id]);
    for (const n of Object.values(page?.entities ?? {})) samples.push(n.name, n.branch);
    for (const c of ctx.options) samples.push(c.label);
  }
  return samples.filter(t => typeof t === 'string').join('|');
}

// The observation protocol supplies no business transaction receipts. Neither
// a model's support grade nor a tap can prove completion or successful payment.
const completed = /(?:已(?:经)?|成功)(?:完成|付款|支付|购买|下单|提交|发送|转账|成功)|(?:支付|付款|购买|下单|提交|发送|转账)(?:成功|完成)/u;
// Literal checks only. Deciding what the user means, which details matter
// and whether different expressions are equivalent belongs to the model.
function grounded(ctx, row, text, scene) {
  if (completed.test(compact(text)) || !matchesEntity(ctx, row.entity, text)) return false;
  if (scene && !selectionsMatch(ctx, text)) return false;
  const quotes = [...text.matchAll(/[「“《]([^」”》]+)[」”》]/gu)];
  const claims = numbers(text);
  const visible = quotes.length || (scene && claims.length) ? observedText(ctx, row.evidence) : '';
  if (quotes.some(m => !compact(visible).includes(compact(m[1])))) return false;
  if (!claims.length) return true;
  const source = new Set(numbers(scene ? visible : requirements(ctx, row).join('|')));
  return claims.every(n => source.has(n));
}

// If the sentence names another visible entity, a matching category by
// itself is insufficient. A pronoun without an explicit name remains legal.
function matchesEntity(ctx, ref, text) {
  const entities = ctx.state.current?.entities;
  if (!ref || !entities || !Object.hasOwn(entities, ref)) return true;
  const bound = entities[ref];
  const sentence = compact(text);
  for (const key of ['name', 'branch']) {
    if (typeof bound[key] !== 'string' || sentence.includes(compact(bound[key]))) continue;
    if (Object.values(entities).some(e => typeof e[key] === 'string' && e[key].length > 1 && sentence.includes(compact(e[key])))) return false;
  }
  return true;
}

// An option belongs to the selected control, not to a neighbouring row.
function selectionsMatch(ctx, text) {
  for (const clause of compact(text).split(/[，,。；;]/u)) {
    const marker = /已(?:经)?选(?:中|择)?|选(?:中|择)?了/u.exec(clause);
    if (!marker) continue;
    const option = clause.slice(marker.index + marker[0].length) || clause.slice(0, marker.index);
    if (!ctx.state.current?.items?.some(item => {
      if (!item.state?.some(s => s === 'selected' || s === 'checked')) return false;
      const label = compact(item.text || item.description || '');
      if (!label || !option.includes(label)) return false;
      return numbers(option).join('|') === numbers(label).join('|');
    })) return false;
  }
  return true;
}

// A detail is a literal qualifier, never a source for the core itself.
// Restrict it to one complete, already cited value. In particular, an
// unselected neighbour or a substring of a negative request cannot qualify.
function verifiedDetail(ctx, row, core, detail, scene) {
  const refs = detail?.evidence;
  if (!Array.isArray(refs) || refs.length !== 1 || !row.evidence.includes(refs[0])) return null;
  const text = detail.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 40 || text.trim() !== text ||
      !matchesEntity(ctx, row.entity, text) || completed.test(compact(text))) return null;
  const sources = requirements(ctx, { ...row, evidence: refs }, scene);
  if (scene && refs[0] === ctx.last.seq && !ctx.omitted?.has(refs[0])) {
    for (const item of ctx.state.current?.items ?? []) {
      if (item.state?.some(s => s === 'selected' || s === 'checked'))
        sources.push(item.text || item.description);
    }
  }
  if (!sources.some(s => typeof s === 'string' && s.trim() === text)) return null;
  // Validate the displayed whole too, including length and private data
  // split across the two parts. Nothing here can repair an invalid core.
  if (!displayText(wording({ description: core, detail: text }))) return null;
  return text;
}

export function checkDescriptions(ctx, review) {
  const p = review.proposal;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return review;
  const issues = new Set(review.issues);
  const permitted = textPermitted(ctx);
  const inspect = (value, row, key) => {
    if (value == null || !permitted) return null;
    const scene = key === 'scene.description';
    const text = displayText(value);
    if (text && Array.isArray(row.evidence) && row.evidence.length &&
        row.evidence.every(n => ctx.liveEvents.has(n)) && grounded(ctx, row, text, scene)) return text;
    issues.add(key);
    return null;
  };
  const optional = (detail, core, row, scene) => {
    if (detail == null || !permitted) return null;
    const head = scene ? 'scene' : 'intent';
    if (!core) {
      issues.add(head + '.description');
      return null;
    }
    const text = verifiedDetail(ctx, row, core, detail, scene);
    if (!text) issues.add(head + '.detail');
    return text;
  };
  const proposal = { ...p, scene_description: null, scene_detail: null };
  if ((p.task || p.stage) && !issues.has('scene') && p.task_support !== 'insufficient' &&
      !review.conflicts?.length && !(Array.isArray(p.intents) && p.intents.some(i => i?.conflicts?.length))) {
    proposal.scene_description = inspect(p.scene_description, p, 'scene.description');
    proposal.scene_detail = optional(p.scene_detail, proposal.scene_description, p, true);
    if (issues.has('scene.description')) {
      proposal.task = proposal.stage = null;
      proposal.task_support = 'insufficient';
    }
  }
  // Discard an invalid sentence with its candidate. Never generalize a
  // rejected specific conflict into a veto against every goal in its class.
  const checkGoal = row => {
    const description = inspect(row.description, row, 'intent.description');
    const detail = optional(row.detail, description, row, false);
    if (!description && (row.description != null || row.detail != null) && (permitted || row.conflicts?.length)) return null;
    if (row.action === 'other' && !description && !row.conflicts?.length) return null;
    return { ...row, description, detail };
  };
  if (Array.isArray(p.intents) && p.intents.length <= 3) {
    const rejected = new Set();
    proposal.intents = p.intents.flatMap(row => {
      if (!row || typeof row !== 'object') return [];
      const checked = checkGoal(row);
      if (!checked) {
        if (Array.isArray(row.actions)) for (const key of row.actions) rejected.add(key);
        return [];
      }
      return [checked];
    });
    // Do not leave a control linked only to a rejected goal. A shared
    // control can still be independently justified by a surviving goal.
    if (rejected.size && Array.isArray(p.actions)) {
      for (const row of proposal.intents)
        if (Array.isArray(row.actions)) for (const key of row.actions) rejected.delete(key);
      proposal.actions = p.actions.filter(key => !rejected.has(key));
    }
  }
  const conflicts = review.conflicts?.map(checkGoal).filter(Boolean);
  return { ...review, proposal, conflicts, issues: [...issues] };
}
