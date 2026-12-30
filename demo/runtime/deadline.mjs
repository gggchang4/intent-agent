import { performance } from 'node:perf_hooks';
import { InferenceError } from '../shared/inference-error.mjs';

export function deadline(start, timeoutMs = 45000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw Error('timeoutMs 需为 1 至 60000 的整数');
  }
  return start + timeoutMs;
}

// Adapters may ignore AbortSignal. Race the deadline too, so a late reply
// cannot overwrite the local forecast or hold the server's only slot.
export async function infer(features, payload, call, until, signal) {
  const remaining = until - performance.now();
  if (signal?.aborted) return { error: 'cancelled' };
  if (remaining <= 0) return { error: 'timeout', retryable: true };

  const timer = new AbortController();
  const combined = signal ? AbortSignal.any([timer.signal, signal]) : timer.signal;
  const aborted = Promise.withResolvers();
  const cancel = () => aborted.reject(combined.reason);
  combined.addEventListener('abort', cancel, { once: true });
  const id = setTimeout(() => timer.abort(new DOMException('Deadline', 'TimeoutError')), Math.ceil(remaining));
  try {
    const pending = call(payload, features, combined);
    const response = await Promise.race([pending, aborted.promise]);
    if (combined.aborted) throw combined.reason;
    if (performance.now() >= until) return { error: 'timeout', retryable: true };
    return { response };
  } catch (failure) {
    if (signal?.aborted) return { error: 'cancelled' };
    if (failure instanceof InferenceError) return { error: failure.reason, retryable: failure.retryable };
    if (timer.signal.aborted || failure?.name === 'TimeoutError' || failure?.name === 'AbortError') {
      return { error: 'timeout', retryable: true };
    }
    if (failure instanceof SyntaxError) return { error: 'malformed' };
    // Fetch rejects with TypeError. A plain Error is also used by older
    // adapters. Let programming errors surface in the caller and tests.
    if (failure?.name === 'TypeError' || failure?.name === 'NetworkError') {
      return { error: 'unavailable', retryable: true };
    }
    if (failure?.name === 'Error') return { error: 'unavailable' };
    throw failure;
  } finally {
    clearTimeout(id);
    combined.removeEventListener('abort', cancel);
  }
}
