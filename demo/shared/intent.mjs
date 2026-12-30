import { objectTypes, targets, verbs } from './vocabulary.mjs';

export const supportLevel = row => (row.support === 'supported' ? 2 : row.support === 'inferred' ? 1 : 0);

// Equal evidence cannot distinguish competing ends. Order remains useful for display.
export function primaryIntent(packet) {
  const rows = packet.user_intents ?? [];
  if (rows.length < 2) return rows[0] ?? null;
  const highest = Math.max(...rows.map(supportLevel));
  const best = rows.filter(row => supportLevel(row) === highest);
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
