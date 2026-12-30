import { readDirectives } from '../prediction/requests.mjs';
import { infer } from './deadline.mjs';

// Start both calls before yielding. Only the primary call can reuse a pending deadline.
export function execute(ctx, plan, until, options) {
  const { signal } = options;
  const pending = plan.shareable && options.pending?.(ctx, plan.predict, until);
  const limit = Math.min(until, pending?.until ?? until);
  const responses = Promise.all([
    plan.local ? { response: { proposal: plan.local, model: 'local', tokens: { input: 0, output: 0 } } }
      : infer(ctx.features, plan.builtIn ? plan.payload : structuredClone(plan.payload),
        pending?.call ?? plan.predict, limit, signal),
    plan.reader ? infer(null, structuredClone(ctx.requestInput), plan.reader, until, signal) : null
  ]);
  return { limit, responses };
}

export function interpret(ctx, reading) {
  if (!ctx.requestInput) return;
  const directives = reading?.response?.proposal?.directives;
  if (reading) ctx.directives = readDirectives(ctx, directives);
  let status = ctx.providedEvidence ? 'provided' : 'missing';
  if (reading) status = reading.error ?? (!ctx.directives ? 'malformed' :
    ctx.directives.length === directives.length ? 'parsed' : 'partial');
  return { status, count: ctx.directives?.length ?? 0, model: reading?.response?.model ?? null };
}

export function usage(response, reading) {
  const extra = reading?.response?.tokens;
  return extra ? {
    input: (response.tokens?.input ?? 0) + (extra.input ?? 0),
    output: (response.tokens?.output ?? 0) + (extra.output ?? 0)
  } : response.tokens;
}
