import { aixMessages } from './aix/messages.mjs';
import { jsonMessages } from './structured.mjs';
import { reading } from './prompt.mjs';

// Keep live objects and event references in a single wire namespace. Ambiguous
// references stay separate, and only a key actually sent to this call can return.
function aliases(items) {
  const names = new Map(Object.keys(items ?? {}).map((key, i) => [key, 'e' + (i + 1)]));
  const keys = new Map([...names].map(([key, name]) => [name, key]));
  const refs = new Map();
  const entities = {};
  for (const [key, name] of names) {
    const { ref, ...fields } = items[key];
    if (ref) refs.set(ref, refs.has(ref) ? null : name);
    entities[name] = fields;
  }
  function restore(row) {
    if (row && typeof row === 'object' && row.entity != null)
      row.entity = keys.get(row.entity) ?? false;
  }
  return { names, refs, entities, restore };
}

// Bindings and omissions belong to one request and never travel to the provider.
export function predictionRequest(payload, features, observation) {
  const objects = aliases(payload.current_view?.entities);
  const keys = new Map();
  const { system, user, omitted } = aixMessages(observation, payload) ??
    jsonMessages(payload, features, objects, keys);
  function restore(p) {
    if (!p || typeof p !== 'object') return;
    for (const row of [p, ...(Array.isArray(p.intents) ? p.intents : [])]) {
      objects.restore(row);
      if (Array.isArray(row?.actions)) row.actions = row.actions.map(k => keys.get(k));
    }
    if (p.next && typeof p.next === 'object') p.next.via = keys.get(p.next.via);
    delete p.branch;
    delete p.prior;
  }
  return { messages: { system, user }, omitted, restore, maxTokens: payload.app_choices ? 1100 : 850 };
}

export function directiveRequest(payload) {
  const objects = aliases(payload.objects);
  const events = payload.events.map(e => ({ ...e, objects: e.objects.map(k => objects.names.get(k)) }));
  const user = JSON.stringify({ events, objects: objects.entities });
  function restore(proposal) {
    if (Array.isArray(proposal?.directives)) proposal.directives.forEach(objects.restore);
  }
  return { messages: { system: reading, user }, restore, maxTokens: 850 };
}
