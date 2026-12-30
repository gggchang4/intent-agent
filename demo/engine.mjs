// Single public API. Detailed decision state stays inside the pipeline.
import { predict as runPrediction } from './runtime/predict.mjs';
import { forecast as preview } from './runtime/prepare.mjs';
import { assemble as assembleProposal } from './runtime/finalize.mjs';
import { learnForegroundTransition as learnTransition } from './forecast/learning.mjs';
import { present } from './delivery/output.mjs';
export { engineVersion, coreText } from './delivery/output.mjs';
export { prepare } from './runtime/prepare.mjs';
export { learnVerifiedMemory } from './forecast/learning.mjs';
export { bindRequestEvidence } from './prediction/requests.mjs';
export { createPredictionSession } from './session/session.mjs';

// Semantic history requires the original, in-process receipt, never caller-supplied prose.
const receipts = new WeakMap();
export function learnForegroundTransition(frames, next, audit, options = {}) {
  return learnTransition(frames, next, audit,
    { ...options, prediction: receipts.get(options.prediction) });
}

export function forecast(frames, options) {
  return present(preview(frames, options), { pending: true });
}

export function assemble(ctx, proposal) {
  return present(assembleProposal(ctx, proposal));
}

export async function predict(frames, history, call, options = {}) {
  const { onForecast } = options;
  const result = await runPrediction(frames, history, call, {
    ...options, onForecast: onForecast && (p => onForecast(present(p, { pending: true })))
  });
  const { model, error, retryable, tokens, latency_ms } = result;
  const delivered = { output: present(result.output, { error }), model, error, retryable,
    ...(tokens && { tokens }), latency_ms };
  if (result.fusion?.binding) receipts.set(delivered, result);
  return delivered;
}

// This contract is available to the server factory, never taken from an HTTP request.
Object.defineProperty(predict, 'supportsSupersession', { value: true });
