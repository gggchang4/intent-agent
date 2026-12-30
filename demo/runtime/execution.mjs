import { readDirectives } from '../observation/requests.mjs';
import { infer } from './deadline.mjs';

// Start both calls before yielding. Only the primary call can reuse a pending deadline.
export function execute(ctx, plan, until, options, previous) {
  const payload = previous && !plan.local ? { ...plan.payload, previous_goal: previous } : plan.payload;
  const { signal } = options;
  const pending = plan.shareable && options.pending?.(ctx, plan.predict, until);
  const limit = Math.min(until, pending?.until ?? until);
  const responses = Promise.all([
    plan.local ? { response: { proposal: plan.local, model: 'local', tokens: { input: 0, output: 0 } } }
      : infer(ctx.features, plan.builtIn ? payload : structuredClone(payload),
        pending?.call ?? plan.predict, limit, signal),
    plan.reader ? infer(null, structuredClone(ctx.requestInput), plan.reader, until, signal) : null
  ]);
  return { limit, responses };
}

// Resolve independent evidence before checking primary failure. Only the
// built-in request builder is authoritative about omitted historical views.
export function evaluateReading(observation, plan, turn, result, reading) {
  const missed = plan.builtIn && !result.error && result.response?.omittedHistoryViews;
  const context = { ...observation, externalCapabilities: plan.providers,
    ...(missed && { omitted: new Set(missed) }) };
  if (!observation.requestInput) return { context };
  const input = reading?.response?.proposal?.directives;
  const rows = reading ? readDirectives(observation, input) : turn?.directives ?? observation.directives;
  let status = observation.providedEvidence ? 'provided' : 'missing';
  if (reading) status = reading.error ?? (!rows ? 'malformed' :
    rows.length === input.length ? 'parsed' : 'partial');
  const interpretation = { status, count: rows?.length ?? 0, model: reading?.response?.model ?? null };
  const directives = turn ? turn.checkDirectives(rows) : rows;
  return { context: { ...context, directives }, interpretation };
}

export function usage(response, reading) {
  const extra = reading?.response?.tokens;
  return extra ? {
    input: (response.tokens?.input ?? 0) + (extra.input ?? 0),
    output: (response.tokens?.output ?? 0) + (extra.output ?? 0)
  } : response.tokens;
}
