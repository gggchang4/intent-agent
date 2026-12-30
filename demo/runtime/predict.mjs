import { performance } from 'node:perf_hooks';
import { captureEvidence } from '../delivery/output.mjs';
import { deadline } from './deadline.mjs';
import { prepare, localForecast } from './prepare.mjs';
import { featuresFor, annotateSemantics } from '../semantic-options.mjs';
import { predictionPlan } from './plan.mjs';
import { beginTurn } from '../session.mjs';
import { execute, interpret, usage } from './execution.mjs';
import { decode } from '../prediction/decode.mjs';
import { finalizePrediction, localResult } from './finalize.mjs';

// onForecast is synchronous and receives a detached snapshot. The final promise
// always belongs to the same frame, even if the caller advances its live log.
export async function predict(frames, history = [], call, options = {}) {
  const start = performance.now();
  if (call !== undefined && typeof call !== 'function') throw Error('推理适配器必须是函数');
  const until = deadline(start, options.timeoutMs);
  const ctx = prepare(structuredClone(frames), structuredClone(history), options);
  ctx.features = featuresFor(options);
  const plan = predictionPlan(ctx, options, call);
  const local = localForecast(ctx);
  const { signal, onForecast } = options;
  const turn = !signal?.aborted && beginTurn(ctx, options.sessionState);
  if (turn?.previous && !plan.local) plan.payload.previous_goal = turn.previous;
  let interpretation;
  const complete = result => ({
    ...result,
    ...(interpretation && { interpretation }),
    latency_ms: Math.round(performance.now() - start)
  });
  const fallback = (error, retryable) => complete(localResult(ctx, plan, turn, local, error, retryable));

  if (signal?.aborted) return fallback('cancelled');
  if (turn && !turn.current()) return fallback('stale');
  if (onForecast) onForecast(captureEvidence(ctx, structuredClone(local)));

  const { limit, responses } = execute(ctx, plan, until, options);
  const [result, reading] = await responses;
  interpretation = interpret(ctx, reading);
  if (interpretation) turn?.checkDirectives();
  if (result.error) return fallback(result.error, result.retryable);

  const { response } = result;
  if (plan.builtIn && response?.omittedHistoryViews) ctx.omitted = new Set(response.omittedHistoryViews);
  const decoded = decode(ctx, response, plan);
  if (!decoded) return fallback('malformed');
  const { output, ranks } = finalizePrediction(ctx, plan, response, decoded);

  if (signal?.aborted) return fallback('cancelled');
  if (performance.now() >= limit) return fallback('timeout', true);
  if (turn) {
    if (!turn.finish(output, decoded)) return fallback('stale');
    annotateSemantics(output, response.output ? response : decoded, ctx);
  }
  return complete({ output: captureEvidence(ctx, output, decoded), model: response.model,
    tokens: usage(response, reading), error: null, ...ranks });
}
