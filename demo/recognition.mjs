import { isApp } from './app-visits.mjs';
import { contextualOnly, visibleEvidence } from './activity.mjs';
import { components } from './intents.mjs';
import { expanded, intentObject, intentVerb } from './vocabulary.mjs';

const graded = s => s === 'inferred' || s === 'supported';
const object = p => p && typeof p === 'object' && !Array.isArray(p);

// Validate each head independently. An invalid optional step cannot discard
// a grounded recognition, and a broken intent must not leave an orphan action.
export function checkRecognition(ctx, p) {
  if (!object(p) || !['task', 'stage', 'intents', 'intent'].some(k => Object.hasOwn(p, k))) return null;
  const issues = [];
  const cited = visibleEvidence(ctx, p.evidence, true);
  const task = expanded.tasks.has(p.task) ? p.task : null;
  const stage = expanded.stages.has(p.stage) ? p.stage : null;
  // Older proposals omit the grade. An explicit abstention or malformed
  // grade must never be promoted to a usable scene.
  const { task_support: support = 'inferred' } = p;
  const scene = cited && (task || stage) && graded(support);
  if ((p.task != null && !task) || (p.stage != null && !stage) ||
      (!graded(support) && support !== 'insufficient') ||
      ((task || stage) && !cited && ctx.state.activity)) issues.push('scene');
  const known = isApp(ctx.last.context.foreground_app_id);
  const keys = new Map(ctx.options.map(c => [c.key, c.object_id]));
  const actions = p.actions ?? [];
  let steps = known && !!ctx.state.activity && Array.isArray(actions) && actions.length <= 3 &&
    actions.every(k => keys.has(k));
  if (p.actions != null && (!Array.isArray(p.actions) || (!steps && actions.length))) issues.push('actions');
  const intents = [], conflicts = [];
  let rows = p.intents;
  if (!Object.hasOwn(p, 'intents') && Object.hasOwn(p, 'intent')) {
    rows = p.intent == null ? [] : [{ action: intentVerb(p.intent), object_type: intentObject(p.intent),
      support: p.intent_support ?? 'inferred', evidence: p.evidence, entity: p.entity, actions }];
  }
  if (!Array.isArray(rows) || rows.length > 3 || (Object.hasOwn(p, 'intent') && Object.hasOwn(p, 'intents'))) {
    issues.push('intent');
    steps = false;
  } else for (const row of rows) {
    const parts = components(row);
    const contrary = row?.conflicts ?? [];
    if (!parts || !graded(row.support) || !visibleEvidence(ctx, row.evidence) ||
        (row.entity != null && (typeof row.entity !== 'string' || !Object.hasOwn(ctx.objects, row.entity))) ||
        !Array.isArray(contrary) || (contrary.length && !visibleEvidence(ctx, contrary))) {
      if (ctx.state.activity) issues.push('intent');
      steps = false;
      continue;
    }
    const entity = known ? row.entity ?? null : null;
    if (contrary.length) {
      conflicts.push({ ...parts, entity, description: row.description, detail: row.detail,
        evidence: [...new Set(row.evidence)], conflicts: [...new Set(contrary)] });
      steps = false;
      continue;
    }
    // Context-only citations cannot attach an operation or a resume branch.
    if (row.evidence.some(n => contextualOnly(ctx.state, n))) steps = false;
    const links = row.actions ?? [];
    if (!Array.isArray(links) || links.length > 3 || !links.every(k => steps && actions.includes(k) &&
        (entity == null || keys.get(k) == null || keys.get(k) === ctx.objects[entity]))) {
      issues.push('actions');
      steps = false;
    }
    intents.push({ ...row, entity, actions: links });
  }
  for (const row of intents) {
    if (!steps) row.actions = [];
    // Only a unanimous, validated control binding can stand in for an
    // omitted entity. Use that identity for both text checks and reuse.
    if (!row.entity && row.actions.length) {
      const id = keys.get(row.actions[0]);
      if (id && row.actions.every(key => keys.get(key) === id))
        row.entity = Object.keys(ctx.objects).find(key => ctx.objects[key] === id) ?? null;
    }
  }
  const proposal = {
    ...p, task: scene ? task : null, stage: scene ? stage : null,
    scene_description: scene && !issues.includes('scene') ? p.scene_description : null,
    task_support: scene ? support : 'insufficient',
    evidence: scene ? [...new Set(p.evidence)] : [],
    entity: known && typeof p.entity === 'string' && Object.hasOwn(ctx.objects, p.entity) ? p.entity : null,
    intents, actions: steps ? actions : [], next: steps ? p.next : null,
    branch: steps ? p.branch : null, prior: undefined, start: undefined
  };
  delete proposal.intent;
  return { proposal, conflicts, issues: [...new Set(issues)] };
}
