import { objectTypes, projectIntent, success, targets, verbs } from './vocabulary.mjs';

export const safeText = s => (typeof s === 'string' ? s.trim().slice(0, 180) : '');
const level = row => (row.support === 'supported' ? 2 : row.support === 'inferred' ? 1 : 0);

// Equal evidence cannot distinguish competing ends. Order remains useful for display.
export function primaryIntent(packet) {
  const rows = packet.user_intents ?? [];
  if (rows.length < 2) return rows[0] ?? null;
  const highest = Math.max(...rows.map(level));
  const best = rows.filter(row => level(row) === highest);
  return best.length === 1 ? best[0] : null;
}

// An old label may be unavailable even for a fully specified new combination.
export function semanticKey(row) {
  const parts = components(row);
  if (!parts) return row?.intent_type;
  if (parts.action === 'other' || parts.object_type === 'other') return 'other';
  return [parts.action, parts.object_type, parts.target];
}

// Also used at the Agent 2 boundary. Never pass arbitrary model text as a code.
export function components(row) {
  if (!verbs.has(row?.action) || !objectTypes.has(row.object_type) || (row.target != null && !targets.has(row.target)))
    return null;
  return { action: row.action, object_type: row.object_type, target: row.target ?? null };
}

function intentRow(id, type, object_id, evidence, memory_refs, why, allowed) {
  return {
    id,
    intent_type: type,
    object_id,
    evidence,
    memory_refs,
    goal: safeText(why) || allowed.labels[type] || null,
    unconfirmed: '用户尚未确认最终目的',
    success_event: success[type] ?? null
  };
}

// Actions refer to current candidate keys. An intent may have no immediate action,
// and the same action can advance several different goals.
export function resolveIntents(ctx, proposal, selection, evidence, allowed, actions) {
  const { chosen, object_id } = selection;
  if (!Array.isArray(proposal.intents)) {
    const type = proposal.intent;
    if (!allowed.intents.has(type)) return [];
    if (actions.length) actions[0].intent_ids.push('i1');
    return [intentRow('i1', type, object_id, evidence.facts, evidence.cited, proposal.why, allowed)];
  }

  const events = new Set(ctx.events.map(e => e.seq));
  const byKey = new Map(chosen.map((c, i) => [c.key, actions[i]]));
  const unique = new Map();
  for (const candidate of proposal.intents) {
    const parts = components(candidate);
    if (
      !parts ||
      !level(candidate) ||
      !Array.isArray(candidate.evidence) ||
      !candidate.evidence.length ||
      !candidate.evidence.every(n => events.has(n))
    )
      continue;
    const { entity, support, actions: keys = [] } = candidate;
    if (entity != null && (typeof entity !== 'string' || !Object.hasOwn(ctx.objects, entity))) continue;
    const object = entity == null ? null : ctx.objects[entity];
    if (parts.target === 'source' && !candidate.evidence.some(n => n < ctx.last.seq && ctx.sources.has(n))) continue;
    if (!Array.isArray(keys) || keys.length > 3 || !keys.every(k => byKey.has(k))) continue;
    const linked = new Set(keys.map(k => byKey.get(k)));
    if ([...linked].some(a => object && a.object_id && a.object_id !== object)) continue;
    const key = JSON.stringify([parts.action, parts.object_type, parts.target, object]);
    const old = unique.get(key);
    if (old && level(old) === level(candidate)) {
      for (const action of linked) old.linked.add(action);
      continue;
    }
    if (old && level(old) > level(candidate)) continue;
    unique.set(key, { ...parts, object, support, linked, why: candidate.why, facts: [...new Set(candidate.evidence)] });
  }

  // Do not add evidence from duplicated guesses or let duplicate actions vote twice.
  const ordered = [...unique.values()];
  if (!ctx.direct) ordered.sort((a, b) => level(b) - level(a));
  const rows = ordered.map((row, i) => {
    const id = 'i' + (i + 1);
    const type = projectIntent(row.action, row.object_type, allowed);
    for (const action of row.linked) action.intent_ids.push(id);
    return {
      ...intentRow(id, type, row.object, row.facts, [], row.why, allowed),
      ...components(row),
      support: row.support
    };
  });
  // Prefer the step of a uniquely supported goal over an inferred rival.
  // An unlinked immediate step is independent and must not be displaced.
  const primary = primaryIntent({ user_intents: rows });
  if (!ctx.direct && primary?.support === 'supported' && actions[0]?.intent_ids.length) {
    const index = actions.findIndex(a => a.intent_ids.includes(primary.id));
    if (index > 0) actions.unshift(...actions.splice(index, 1));
  }
  return rows;
}
