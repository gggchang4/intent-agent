import { recordKey } from '../shared/identity.mjs';
import { components } from '../prediction/intents.mjs';

// Snapshot ordinals (obj_1, node 7, etc.) are never cross-view identities.
// Require a unique stable typed reference. Otherwise the binding dies with
// the view. A null binding means a category, not a claim about an entity.
export function bindings(ctx) {
  const byId = new Map(), byKey = new Map();
  for (const [name, id] of Object.entries(ctx.objects)) {
    const e = ctx.v.entities[name];
    const refs = ['object_ref', 'order_ref', 'media_ref', 'conversation_ref']
      .filter(k => typeof e[k] === 'string' && e[k].trim()).map(k => [k, e[k]]);
    const scope = refs.length ? refs : [ctx.last.seq, ctx.last.revision, name];
    const key = recordKey(ctx.v.app_id, ctx.v.app_build, e.type, scope);
    byId.set(id, key);
    byKey.set(key, byKey.has(key) ? null : id);
  }
  return { byId, byKey };
}

// A user may veto a goal before it is ever proposed. Preserve only scoped
// negative checks, never an affirmative instruction or a previous model label.
// Rebinding requires both the same live utterance and a unique current entity.
export function applyVetoes(vetoes, { byId, byKey }, ctx) {
  const readings = ctx.directives ?? [];
  for (const row of readings) {
    const binding = byId.get(row.object);
    if (!binding || !byKey.get(binding)) continue;
    const key = recordKey(binding, row.action, row.object_type, row.target);
    const old = vetoes.get(key);
    if (row.state === 'affirm' && old && row.seq > old.seq) vetoes.delete(key);
    if (['deny', 'withdraw'].includes(row.state) && (!old || row.seq > old.seq)) {
      vetoes.set(key, { ...components(row), seq: row.seq, state: row.state, binding });
    }
  }
  const carry = [];
  for (const [key, veto] of vetoes) {
    if (!ctx.liveEvents.has(veto.seq)) {
      vetoes.delete(key);
      continue;
    }
    const object = byKey.get(veto.binding);
    if (!object || !ctx.sources.has(veto.seq)) continue;
    const entity = Object.keys(ctx.objects).find(k => ctx.objects[k] === object);
    if (!ctx.requestInput?.events.some(e => e.seq === veto.seq && e.objects.includes(entity))) continue;
    if (readings.some(r => r.seq === veto.seq && r.object === object && r.action === veto.action &&
        r.target === veto.target && r.state === veto.state)) continue;
    carry.push({ ...components(veto), seq: veto.seq, state: veto.state, object, entity });
  }
  return carry.length ? [...readings, ...carry].sort((a, b) => a.seq - b.seq) : ctx.directives;
}
