import { decodeProposal } from '../prediction/decode.mjs';
import { contextualPrediction } from '../prediction/refine.mjs';
import { captureEvidence } from '../delivery/output.mjs';
import { beginTurn } from '../session/session.mjs';
import { annotateSemantics } from '../prediction/evidence.mjs';
import { rankApplications, fallbackDiagnostics } from '../forecast/ranking/policy.mjs';

function finalize(ctx, raw, request) {
  const result = contextualPrediction(ctx, raw);
  result.foreground_forecast = ctx.foreground;
  if (request) result.basis.action = 'linked_request';
  return result;
}

export function assemble(ctx, p) {
  const review = decodeProposal(ctx, p);
  const output = finalize(ctx, review.raw, false);
  if (ctx.structured) beginTurn(ctx).finish(output, review);
  annotateSemantics(output, review, ctx);
  return captureEvidence(ctx, output, review);
}

export function finalizePrediction(ctx, plan, response, decoded) {
  const { raw, invalidSemantic } = decoded;
  const output = finalize(ctx, raw, plan.request);
  if (!plan.request && plan.local?.actions?.length) output.basis.action = 'local_search';
  if (!ctx.structured && !invalidSemantic) annotateSemantics(output, response.output ? response : decoded, ctx);
  const ranks = rankApplications(ctx, plan, raw, output, response, invalidSemantic);
  if (plan.deferred) ranks.deferred = 'composing';
  return { output, ranks };
}

export function localResult(ctx, plan, turn, local, error, retryable = false) {
  if (turn && !turn.current()) {
    error = 'stale';
    retryable = false;
  } else if (turn && error !== 'cancelled') {
    turn.finish(local, undefined, ctx);
    annotateSemantics(local, { proposal: { intents: [], task: local.current_task?.task_type,
      task_support: 'inferred', evidence: local.current_task?.evidence } }, ctx);
  }
  return {
    output: captureEvidence(ctx, local, { error }),
    model: null, error, retryable,
    ...fallbackDiagnostics(ctx, plan, local, error)
  };
}
