// Single public API. Detailed decision state stays inside the pipeline.
import * as pipeline from './pipeline.mjs';
import { present } from './output.mjs';
export { engineVersion, coreText } from './output.mjs';
export { prepare, learnVerifiedMemory, bindRequestEvidence, createPredictionSession } from './pipeline.mjs';

// Semantic history requires the original, in-process receipt, never caller-supplied prose.
const receipts = new WeakMap();
export function learnForegroundTransition(frames, next, audit, options = {}) {
  return pipeline.learnForegroundTransition(frames, next, audit,
    { ...options, prediction: receipts.get(options.prediction) });
}

export function forecast(frames, options) {
  return present(pipeline.forecast(frames, options), { pending: true });
}

export function assemble(ctx, proposal) {
  return present(pipeline.assemble(ctx, proposal));
}

export async function predict(frames, history, call, options = {}) {
  const { onForecast } = options;
  const result = await pipeline.predict(frames, history, call, {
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
