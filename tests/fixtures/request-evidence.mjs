import { bindRequestEvidence, prepare } from '../../demo/engine.mjs';

// Structured observations from a separate test adapter. Keep the original
// language-only traces untouched. Never infer polarity from a fixture string.
export const route = { action: 'navigate', object_type: 'location' };
export const share = { action: 'share', object_type: 'location', target: 'source' };
export const phone = { action: 'call', object_type: 'store' };

export function readings(frames, ...rows) {
  return rows.map(row => {
    const f = frames.find(frame => frame.seq === (row.seq ?? frames[0].seq));
    return { seq: f.seq, entity: 'e1', quote: f.action.region, state: 'affirm', ...row };
  });
}

export function observed(frames, ...rows) {
  return { requestEvidence: bindRequestEvidence(prepare(frames), readings(frames, ...rows)) };
}
