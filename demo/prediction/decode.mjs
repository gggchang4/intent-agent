import { snapshot, SnapshotError } from '../delivery/snapshot.mjs';
import { assembleBase as packProposal, InvalidProposal, snapshotReply } from './proposal.mjs';
import { checkRecognition } from './recognition.mjs';
import { readDescriptions } from './description.mjs';
import { filterResumes } from '../observation/task.mjs';

// Read the reply before resolving optional state or control references. A
// rejected legacy plan can still carry independent text or an app ranking.
export function decodeProposal(ctx, p, allowDestination = false) {
  if (!p || typeof p !== 'object' || Array.isArray(p) ||
      !['task', 'stage', 'intents', 'intent', 'scene_description'].some(k => Object.hasOwn(p, k)) &&
      !(allowDestination && p.destination)) throw new InvalidProposal('缺少提案');
  const { text, proposal } = readDescriptions(ctx, p);
  const review = ctx.structured ? checkRecognition(ctx, proposal) : { proposal };
  try {
    return { ...review, text, raw: packProposal(ctx, review.proposal) };
  } catch (error) {
    if (!(error instanceof InvalidProposal) ||
        !(text.scene || text.goals.length || (allowDestination && p.destination))) throw error;
    const raw = packProposal(ctx, { task: null, intent: null, actions: [] });
    return { raw, text, invalidSemantic: true };
  }
}

export function assembleBase(ctx, proposal) {
  return decodeProposal(ctx, proposal).raw;
}

export function decode(ctx, response, plan) {
  if (response?.output) {
    if (response.output.schema_version !== 1) return null;
    const packet = snapshotReply(ctx, response.output);
    if (!packet) return null;
    try {
      const raw = snapshot(ctx, filterResumes(ctx, packet));
      if (packet.basis) raw.basis = packet.basis;
      return { raw };
    } catch (error) {
      if (error instanceof SnapshotError) return null;
      throw error;
    }
  }
  try {
    return decodeProposal(ctx, response?.proposal, !!plan.payload.app_choices);
  } catch (error) {
    if (!(error instanceof InvalidProposal)) throw error;
    return null;
  }
}
