import { performance } from 'node:perf_hooks';
import { captureEvidence } from '../delivery/output.mjs';
import { deadline } from './deadline.mjs';
import { preparePrediction, localForecast } from './prepare.mjs';
import { featuresFor } from './options.mjs';
import { annotateSemantics } from '../prediction/evidence.mjs';
import { predictionPlan } from './plan.mjs';
import { beginTurn } from '../session/session.mjs';
import { execute, evaluateReading, usage } from './execution.mjs';
import { decode } from '../prediction/decode.mjs';
import { finalizePrediction, localResult } from './finalize.mjs';

// onForecast is synchronous and receives a detached snapshot. The final promise
// always belongs to the same frame, even if the caller advances its live log.
export async function predict(frames, history = [], call, options = {}) {
  const start = performance.now();
  if (call !== undefined && typeof call !== 'function') throw Error('推理适配器必须是函数');
  const until = deadline(start, options.timeoutMs);
  const input = preparePrediction(frames, history, options, call !== undefined);
  const observation = { ...input, features: featuresFor(options) };
  const plan = predictionPlan(observation, options, call);
  const local = localForecast(observation);
  const { signal, onForecast } = options;
  const turn = !signal?.aborted && beginTurn(observation, options.sessionState);
  const complete = (result, interpretation) => ({
    ...result, ...(interpretation && { interpretation }),
    latency_ms: Math.round(performance.now() - start)
  });

  if (signal?.aborted) return complete(localResult(observation, plan, turn, local, 'cancelled'));
  if (turn && !turn.current()) return complete(localResult(observation, plan, turn, local, 'stale'));
  if (onForecast) onForecast(captureEvidence(observation, structuredClone(local)));

  const { limit, responses } = execute(observation, plan, until, options, turn?.previous);
  const [result, reading] = await responses;
  const { context: ctx, interpretation } = evaluateReading(observation, plan, turn, result, reading);
  const fallback = (error, retryable) => complete(localResult(ctx, plan, turn, local, error, retryable), interpretation);
  if (result.error) return fallback(result.error, result.retryable);

  const { response } = result;
  const decoded = decode(ctx, response, plan);
  if (!decoded) return fallback('malformed');
  const { output, ranks } = finalizePrediction(ctx, plan, response, decoded);

  if (signal?.aborted) return fallback('cancelled');
  if (performance.now() >= limit) return fallback('timeout', true);
  if (turn) {
    if (!turn.finish(output, decoded, ctx)) return fallback('stale');
    annotateSemantics(output, response.output ? response : decoded, ctx);
  }
  return complete({ output: captureEvidence(ctx, output, decoded), model: response.model,
    tokens: usage(response, reading), error: null, ...ranks }, interpretation);
}
