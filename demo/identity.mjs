import { createHash } from 'node:crypto';

// Keep the encoding and field order of persisted habit, transition and semantic
// records. These are local lookup keys, never credentials.
export function recordKey(...fields) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('base64url').slice(0, 24);
}

export const validKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{24}$/.test(value);

// A version can be reused after logout. Bind the transport to the session's
// account without placing a stable identifier in Agent 2's semantic input.
export function accountScope(session, owner) {
  return owner == null ? undefined : recordKey(session, owner);
}

export function packetScope({ session, observed }) {
  return observed.account_scope ?? accountScope(session, observed.user_ref);
}
