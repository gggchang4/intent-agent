import { observedGoal } from '../observation/activity.mjs';
import { primaryIntent, semanticKey } from '../shared/intent.mjs';
import { vocabularyFor } from '../shared/vocabulary.mjs';

const statuses = new Set(['supported', 'inferred', 'insufficient']);
function evidence(type, status) {
  if (!type) return { status: 'insufficient' };
  return { mapping: type === 'other' ? 'unmapped' : 'mapped', ...(statuses.has(status) && { status }) };
}

// Status belongs to the original label. A rule may propose a new label but
// cannot inherit the model's claim that it was observed directly.
function support(row, type, proposed, status, proposal) {
  if (!row) return evidence(null);
  // A replayed packet is not a fresh model proposal. Its support cannot be re-certified.
  if (!proposal) return evidence(type, 'insufficient');
  if (type !== proposed) return { ...evidence(type, 'inferred'), source: 'rule' };
  const cited = Array.isArray(proposal.evidence) ? proposal.evidence : [];
  const valid = row.evidence?.some(seq => cited.includes(seq));
  if (!valid && (status === 'supported' || cited.length)) return evidence(type, 'insufficient');
  return evidence(type, status);
}

function semanticState(output, proposal, allowedStages) {
  const task = output.current_task;
  const intent = primaryIntent(output);
  return {
    task: support(task, task?.task_type, proposal?.task, proposal?.task_support, proposal),
    intent: proposal?.intents
      ? evidence(semanticKey(intent), intent?.support)
      : support(intent, intent?.intent_type, proposal?.intent, proposal?.intent_support, proposal),
    stage: output.current_task?.stage ?? (allowedStages.has(proposal?.stage) ? proposal.stage : null)
  };
}

// Standard adapters may opt in by returning grades. A replayed annotation
// must pass through support() too, even if the caller switched modes.
export function annotateSemantics(output, response, ctx) {
  const { features, requestInput } = ctx;
  const proposal = response.output ? undefined : response.proposal;
  if (response.output) {
    for (const row of output.user_intents) if (row.support) row.support = 'insufficient';
  }
  const graded = proposal?.task_support !== undefined || proposal?.intent_support !== undefined;
  const recognized = output.current_task || output.user_intents.length;
  if (features || proposal?.intents || response.output || (graded && recognized)) {
    output.semantic_state = semanticState(output, proposal, vocabularyFor(features, proposal).stages);
    // A flat label carries no object/recipient binding to corroborate a text request.
    if (!proposal?.intents && output.semantic_state.intent.status === 'supported' &&
        (requestInput || !observedGoal(ctx, primaryIntent(output))))
      output.semantic_state.intent.status = 'inferred';
  }
}
